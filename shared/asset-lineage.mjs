const uniqueIds = values => [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string' && value))];
const time = asset => Date.parse(asset?.createdAt || '') || 0;

/** Build a read-only index. Recorded input IDs always take priority over graph inference. */
export function buildAssetLineage(project = {}, catalog = {}) {
  const assets = project?.assets || [];
  const nodes = project?.graph?.nodes || [];
  const edges = project?.graph?.edges || [];
  const assetMap = new Map(assets.map(asset => [asset.id, asset]));
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  const scriptMap = new Map((catalog.scripts || []).map(script => [script.key, script]));
  const owners = new Map();
  const currentIds = new Set(), previousIds = new Set();
  for (const [nodeId, runtime] of Object.entries(project?.runtime || {})) {
    for (const output of runtime.outputs || []) {
      if (!assetMap.has(output.id)) continue;
      owners.set(output.id, nodeId);
      if (nodeMap.get(nodeId)?.kind !== 'script') continue;
      if (runtime.status === 'completed') currentIds.add(output.id);
      else previousIds.add(output.id);
    }
  }
  const entries = new Map();
  for (const asset of assets) {
    const producer = asset.producerNode || {};
    const nodeId = asset.producerNodeId || producer.id || owners.get(asset.id);
    const node = nodeMap.get(nodeId);
    const scriptKey = producer.scriptKey || node?.data?.scriptKey || null;
    const definition = scriptMap.get(scriptKey);
    const label = producer.label || node?.data?.label || definition?.label
      || (nodeId ? node ? '处理节点' : '已移除节点' : '原始素材');
    const outputPort = typeof asset.outputPort === 'string' && asset.outputPort ? asset.outputPort : 'output';
    const outputLabel = outputPort === 'output' ? null
      : definition?.outputs?.find(port => (port.id || 'output') === outputPort)?.label || outputPort;
    const recorded = asset.lineageVersion === 1 && Array.isArray(asset.inputAssetIds);
    const original = !asset.runId && !nodeId && (['import', 'link'].includes(asset.origin)
      || (!asset.origin && asset.lineageVersion == null));
    const inline = recorded && !asset.inputAssetIds.length && !original && Boolean(asset.origin === 'inline' || nodeId || asset.runId);
    const parentIds = recorded ? uniqueIds(asset.inputAssetIds) : [];
    const provenance = original ? 'original' : inline ? 'inline' : recorded ? 'recorded' : 'unknown';
    const rootIds = original || inline ? [asset.id] : recorded ? uniqueIds(asset.sourceAssetIds) : [];
    const runtime = project?.runtime?.[nodeId];
    entries.set(asset.id, {id: asset.id, asset, parentIds, rootIds, provenance, outputPort, outputLabel,
      isCurrent: currentIds.has(asset.id), isPrevious: previousIds.has(asset.id),
      status: original ? 'original' : currentIds.has(asset.id) ? 'completed' : previousIds.has(asset.id) ? runtime?.status || 'stale' : 'history',
      sourceNode: {id: nodeId || null, label, scriptKey, outputPort, removed: Boolean(nodeId && !node)},
      nodeLabel: outputLabel ? `${label} · ${outputLabel}` : label, relation: recorded ? 'input' : null,
      reason: original ? '原始导入素材' : inline ? '未连接素材的独立生成结果' : recorded ? '已记录实际输入素材' : '历史文件未记录输入来源'});
  }
  const originalRoots = [...entries.values()].filter(entry => entry.provenance === 'original');
  const roots = [...entries.values()].filter(entry => ['original', 'inline'].includes(entry.provenance));

  // A legacy graph describes today's wiring, not historical input versions.
  // Only infer membership when the entire project has one original source and
  // the surviving producer ancestry reaches it without independent generators.
  function graphSources(nodeId, visited = new Set()) {
    if (visited.has(nodeId)) return null;
    const node = nodeMap.get(nodeId);
    if (!node) return null;
    const nextVisited = new Set(visited).add(nodeId);
    if (node.kind === 'media') {
      const entry = entries.get(node.data?.assetId);
      if (!entry) return null;
      if (entry.provenance === 'original' || entry.provenance === 'inline') return new Set(entry.rootIds);
      if (entry.provenance === 'recorded' && entry.rootIds.length) return new Set(entry.rootIds);
      // Reinserted generated media must not be mistaken for raw input.
      return null;
    }
    const incoming = edges.filter(edge => edge.target === nodeId);
    if (!incoming.length) return null;
    const found = new Set();
    for (const edge of incoming) {
      const sourceIds = graphSources(edge.source, nextVisited);
      if (!sourceIds) return null;
      for (const id of sourceIds) found.add(id);
    }
    return found;
  }
  for (const entry of entries.values()) {
    if (entry.provenance !== 'unknown' || originalRoots.length !== 1) continue;
    const sources = graphSources(entry.sourceNode.id);
    if (!sources || sources.size !== 1 || !sources.has(originalRoots[0].id)) continue;
    entry.rootIds = [...sources];
    entry.provenance = 'inferred';
    entry.relation = 'root-only';
    entry.reason = '历史来源依据当前连线和唯一原始素材推断，未记录当时的输入版本';
    const incoming = edges.find(edge => edge.target === entry.sourceNode.id);
    const upstream = nodeMap.get(incoming?.source);
    if (upstream?.kind === 'media' && upstream.data.assetId === originalRoots[0].id) {
      entry.parentIds = [originalRoots[0].id];
      entry.relation = 'inferred-input';
    } else if (upstream?.kind === 'script' && entry.asset.runId) {
      const candidates = assets.filter(asset => asset.id !== entry.id && asset.runId === entry.asset.runId
        && (asset.producerNodeId || asset.producerNode?.id) === upstream.id
        && (asset.outputPort || 'output') === (incoming.sourceHandle || 'output')
        && (!time(asset) || !time(entry.asset) || time(asset) <= time(entry.asset)));
      if (candidates.length === 1) {
        entry.parentIds = [candidates[0].id];
        entry.relation = 'inferred-input';
      }
    }
  }

  // Follow recorded IDs for outputs created after this feature was introduced.
  // Preserve explicitly recorded missing root IDs rather than adopting a new root.
  const resolving = new Set();
  function resolveRoots(entry) {
    if (entry.provenance !== 'recorded' || entry.rootIds.length) return entry.rootIds;
    if (resolving.has(entry.id)) return [];
    resolving.add(entry.id);
    const found = new Set();
    let unresolved = !entry.parentIds.length;
    for (const id of entry.parentIds) {
      const parent = entries.get(id);
      if (!parent) { unresolved = true; continue; }
      const ids = resolveRoots(parent);
      if (!ids.length) unresolved = true;
      for (const rootId of ids) found.add(rootId);
    }
    resolving.delete(entry.id);
    if (!unresolved) entry.rootIds = [...found];
    return entry.rootIds;
  }
  for (const entry of entries.values()) resolveRoots(entry);
  const confidenceVisiting = new Set();
  function rootConfidence(entry) {
    if (entry.rootProvenance) return entry.rootProvenance;
    if (confidenceVisiting.has(entry.id)) return 'unknown';
    confidenceVisiting.add(entry.id);
    let value;
    if (entry.provenance === 'original' || entry.provenance === 'inline') value = entry.provenance;
    else if (entry.provenance === 'inferred') value = 'inferred';
    else if (!entry.rootIds.length) value = 'unknown';
    else if (['recorded', 'inferred', 'unknown'].includes(entry.asset.sourceLineage)) value = entry.asset.sourceLineage;
    else {
      const parents = entry.parentIds.map(id => entries.get(id));
      const inherited = parents.map(parent => parent ? rootConfidence(parent) : 'unknown');
      value = inherited.includes('unknown') ? 'unknown' : inherited.includes('inferred') ? 'inferred' : 'recorded';
    }
    confidenceVisiting.delete(entry.id);
    entry.rootProvenance = value;
    entry.rootConfidence = value;
    if (entry.provenance === 'recorded' && value === 'inferred') entry.reason = '实际输入已记录，原始素材归属仍依据历史推断';
    return value;
  }
  for (const entry of entries.values()) rootConfidence(entry);
  const children = new Map(assets.map(asset => [asset.id, []]));
  for (const entry of entries.values()) {
    entry.parentAssetIds = entry.parentIds;
    entry.rootAssetIds = entry.rootIds;
    entry.missingParentIds = entry.parentIds.filter(id => !entries.has(id));
    entry.missingRootIds = entry.rootIds.filter(id => !entries.has(id));
    if (entry.missingParentIds.length || entry.missingRootIds.length) entry.reason = '记录中的来源素材已删除或不可用';
    for (const id of entry.parentIds) if (id !== entry.id && children.has(id)) children.get(id).push(entry);
    if (entry.relation === 'root-only') for (const id of entry.rootIds) if (id !== entry.id && children.has(id)) children.get(id).push(entry);
    // Deleting an intermediate file must not hide surviving descendants whose
    // recorded original source still exists. This is a display membership edge,
    // not a replacement for the missing actual input relationship.
    if (entry.provenance === 'recorded' && entry.missingParentIds.length) {
      entry.relation = 'source-only';
      for (const id of entry.rootIds) if (id !== entry.id && children.has(id)
        && !children.get(id).some(child => child.id === entry.id)) children.get(id).push(entry);
    }
  }
  const rootSet = new Set(roots.map(entry => entry.id));
  const unresolved = [...entries.values()].filter(entry => !rootSet.has(entry.id)
    && (!entry.rootIds.length || entry.rootIds.some(id => !rootSet.has(id))));
  return {roots, entries, children, unresolved,
    getRoots: assetId => (entries.get(assetId)?.rootIds || []).map(id => entries.get(id)).filter(Boolean)};
}
