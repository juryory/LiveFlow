import {buildAssetLineage} from '../../../shared/asset-lineage.mjs';

export const RESULT_NODE_WIDTH = 270;
export const RESULT_NODE_HEIGHT = 170;
const time = entry => Date.parse(entry.asset.createdAt || '') || 0;
const ordered = (a, b) => Number(b.isCurrent) - Number(a.isCurrent) || time(b) - time(a) || a.id.localeCompare(b.id);
const rootLike = entry => entry && ['original', 'inline'].includes(entry.provenance);
const inferredOrigin = entry => entry.provenance === 'inferred' || entry.rootProvenance === 'inferred' || entry.asset.sourceLineage === 'inferred';
const dedupe = entries => [...new Map(entries.filter(Boolean).map(entry => [entry.id, entry])).values()];

function emptyHistory(entry = null) {
  return {entry, historyKind: 'source', versions: [], independentVersions: [], descendants: [], derivedEntries: [], treeEntries: [], rootEntries: [], children: new Map(),
    historyItems: [], historyCount: 0, versionCount: 0, inferredCount: 0, unattached: []};
}

function walkChildren(index, seeds) {
  const found = new Map(seeds.map(entry => [entry.id, entry]));
  const pending = [...found.keys()];
  while (pending.length) {
    for (const child of index.children.get(pending.shift()) || []) {
      if (found.has(child.id)) continue;
      found.set(child.id, child);
      pending.push(child.id);
    }
  }
  return found;
}

function reaches(adjacency, source, target) {
  const pending = [source], seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...(adjacency.get(id) || []));
  }
  return false;
}

function layout(nodes, edges, selectedRootId) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const parents = new Map(nodes.map(node => [node.id, []]));
  const next = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) {
    incoming.set(edge.target, incoming.get(edge.target) + 1);
    next.get(edge.source).push(edge.target);
    parents.get(edge.target).push(edge.source);
  }
  const queue = nodes.filter(node => incoming.get(node.id) === 0).map(node => node.id);
  const depth = new Map(nodes.map(node => [node.id, 0]));
  while (queue.length) {
    const id = queue.shift();
    for (const child of next.get(id)) {
      depth.set(child, Math.max(depth.get(child), depth.get(id) + 1));
      incoming.set(child, incoming.get(child) - 1);
      if (incoming.get(child) === 0) queue.push(child);
    }
  }
  const levels = new Map();
  for (const node of nodes) {
    const level = depth.get(node.id);
    if (!levels.has(level)) levels.set(level, []);
    levels.get(level).push(node);
  }
  const widest = Math.max(1, ...[...levels.values()].map(level => level.length));
  const placed = new Map();
  for (const [level, items] of [...levels.entries()].sort((a, b) => a[0] - b[0])) {
    const center = node => {
      const values = parents.get(node.id).map(id => placed.get(id)).filter(Number.isFinite);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
    };
    items.sort((a, b) => Number(b.id === selectedRootId) - Number(a.id === selectedRootId)
      || center(a) - center(b) || ordered(a.data.entry, b.data.entry));
    items.forEach((node, row) => {
      node.position = {x: level * 350, y: ((widest - items.length) / 2 + row) * 220};
      placed.set(node.id, node.position.y);
    });
  }
  return [...byId.values()];
}

/** File results are a read-only graph; this never changes project.graph or assets. */
export function buildResultGraph(project, catalog = {}, rootAssetId) {
  const index = buildAssetLineage(project, catalog);
  const root = index.roots.find(entry => entry.id === rootAssetId) || null;
  const family = root ? [...index.entries.values()].filter(entry => entry.id !== root.id && entry.rootIds.includes(root.id)) : [];
  const current = family.filter(entry => entry.isCurrent);
  const history = family.filter(entry => !entry.isCurrent);
  const historyCache = new Map();

  function historyFor(assetId) {
    if (historyCache.has(assetId)) return historyCache.get(assetId);
    const entry = index.entries.get(assetId);
    if (!entry) return emptyHistory();
    const contextRoots = entry.rootIds.includes(root?.id) ? [root.id] : entry.rootIds;
    const sameSource = other => contextRoots.some(id => other.rootIds.includes(id));
    const producerId = entry.sourceNode?.id;
    const sameOutput = other => other.outputPort === entry.outputPort;
    const historyKind = entry.provenance === 'inline' ? 'independent' : entry.provenance === 'original' ? 'source' : 'versions';
    const versions = historyKind === 'source' ? [] : dedupe([entry, ...[...index.entries.values()].filter(other => other.id !== entry.id
      && producerId && other.sourceNode?.id === producerId && sameOutput(other)
      && other.provenance !== 'original' && sameSource(other))]).sort(ordered);
    // Separate prompt-only generations have their own roots. They are related
    // generations from one operator, not versions of an unrelated source file.
    const independentVersions = historyKind === 'independent' && producerId
      ? [...index.roots].filter(other => other.id !== entry.id && other.provenance === 'inline'
        && other.sourceNode?.id === producerId && sameOutput(other)).sort(ordered) : [];
    const seeds = historyKind === 'source' ? [entry] : dedupe([...versions, ...independentVersions]);
    const seedIds = new Set(seeds.map(item => item.id));
    const walked = walkChildren(index, seeds);
    const scoped = historyKind === 'source' ? [...index.entries.values()].filter(other => other.id !== entry.id && other.rootIds.includes(entry.id)) : [...walked.values()];
    const derivedEntries = scoped.filter(other => !seedIds.has(other.id)).sort(ordered);
    const descendants = derivedEntries.filter(other => !other.isCurrent);
    const historicalVersions = [...versions, ...independentVersions].filter(other => other.id !== entry.id && !other.isCurrent);
    const historyItems = dedupe([...historicalVersions, ...descendants]).sort(ordered);

    // A historical version can still be the actual input of a current result.
    // Preserve that branch and its current status instead of calling every file
    // in the history panel historical or silently substituting the latest input.
    const keep = new Set(walked.keys());
    const children = new Map([...keep].map(id => [id, []]));
    const adjacency = new Map([...keep].map(id => [id, []]));
    for (const id of keep) for (const child of index.children.get(id) || []) {
      if (!keep.has(child.id) || id === child.id || reaches(adjacency, child.id, id)) continue;
      adjacency.get(id).push(child.id);
      children.get(id).push(child);
    }
    const rootEntries = seeds.filter(seed => keep.has(seed.id) && children.get(seed.id)?.length).sort(ordered);
    const unattached = derivedEntries.filter(other => !walked.has(other.id));
    const result = {entry, historyKind, versions, independentVersions, descendants, derivedEntries, treeEntries: [...keep].map(id => index.entries.get(id)), rootEntries, children,
      historyItems, historyCount: historyItems.length, versionCount: historicalVersions.length,
      inferredCount: historyItems.filter(inferredOrigin).length, unattached};
    historyCache.set(assetId, result);
    return result;
  }

  if (!root) return {index, root, family, current, history, nodes: [], edges: [], unresolved: index.unresolved, historyFor, cycleEdgesSkipped: 0};
  const visible = new Set([root.id, ...current.map(entry => entry.id)]);
  const pending = current.map(entry => entry.id);
  while (pending.length) {
    const entry = index.entries.get(pending.pop());
    for (const parentId of entry?.parentIds || []) {
      if (!index.entries.has(parentId) || visible.has(parentId)) continue;
      visible.add(parentId);
      pending.push(parentId);
    }
  }
  const adjacency = new Map([...visible].map(id => [id, []]));
  const edges = [];
  let cycleEdgesSkipped = 0;
  function addEdge(source, target, data, label) {
    if (source === target || !visible.has(source) || !visible.has(target)) { if (source === target) cycleEdgesSkipped += 1; return; }
    if (edges.some(edge => edge.source === source && edge.target === target)) return;
    if (reaches(adjacency, target, source)) { cycleEdgesSkipped += 1; return; }
    adjacency.get(source).push(target);
    edges.push({id: `result:${source}:${target}`, source, target, sourceHandle: 'output', targetHandle: 'input',
      data, ...(label ? {label} : {})});
  }
  const visibleEntries = [...visible].map(id => index.entries.get(id)).sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  for (const entry of visibleEntries) for (const parentId of entry.parentIds) {
    const inferred = entry.provenance === 'inferred' || entry.relation === 'inferred-input';
    const snapshot = entry.asset.inputSnapshots?.find(item => item.id === parentId);
    const parent = index.entries.get(parentId);
    const inputVersionChanged = Boolean(snapshot?.relativePath && parent?.asset.relativePath && snapshot.relativePath !== parent.asset.relativePath);
    addEdge(parentId, entry.id, {kind: 'input', inferred, originInferred: inferredOrigin(entry), detached: false, membership: false,
      inputVersionChanged, inputSnapshot: snapshot || null}, inferred ? '来源推断' : inputVersionChanged ? '生成时输入版本' : undefined);
  }
  // Membership is intentionally a dashed, labelled edge. It must never look
  // like a direct input when the historical input is missing or unrecorded.
  for (const entry of visibleEntries) {
    if (entry.id === root.id || rootLike(entry) || !entry.rootIds.includes(root.id) || reaches(adjacency, root.id, entry.id)) continue;
    const inferred = inferredOrigin(entry);
    const detached = Boolean(entry.missingParentIds?.length);
    addEdge(root.id, entry.id, {kind: 'source-membership', inferred, detached, membership: true, originInferred: inferred},
      detached ? '原始归属 · 上游已删除' : inferred ? '原始归属推断' : '原始归属');
  }
  const nodes = visibleEntries.map(entry => {
    const bundle = historyFor(entry.id);
    const isRoot = rootLike(entry);
    return {id: entry.id, type: 'result', position: {x: 0, y: 0}, data: {entry, isRoot, isSelectedRoot: entry.id === root.id,
      isBridge: !isRoot && !entry.isCurrent, isOtherSource: entry.id !== root.id && !entry.rootIds.includes(root.id),
      historyCount: bundle.historyKind === 'source' ? bundle.historyCount : bundle.versionCount,
      versionCount: bundle.versionCount, relatedHistoryCount: bundle.historyCount}};
  });
  return {index, root, family, current, history, nodes: layout(nodes, edges, root.id), edges, unresolved: index.unresolved, historyFor, cycleEdgesSkipped};
}

export function getResultHistory(model, assetId) {
  return model?.historyFor?.(assetId) || emptyHistory();
}
