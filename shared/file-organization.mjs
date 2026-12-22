import {buildSourceFolders} from './artifact-folders.mjs';

const processScripts = new Set(['text_input', 'transcode', 'asr', 'split_srt', 'merge_srt', 'full_transcript', 'short_subtitle',
  'parse_document', 'split_document', 'group_documents', 'collection_item', 'summary_parts', 'summary_merge']);
const directoryValues = new Set(['root', 'process']);
export function outputDirectory(node, port = 'output', asset = {}) {
  const configured = node?.data?.outputDirectories?.[port];
  if (directoryValues.has(configured)) return configured;
  if (!node && directoryValues.has(asset.fileDirectory)) return asset.fileDirectory;
  const key = node?.data?.scriptKey || asset.producerNode?.scriptKey;
  return port === 'context' || processScripts.has(key) ? 'process' : 'root';
}

// Use the upload timestamp for both the browser and ZIP, even after a rerun.
const uploadClock = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function uploadName(name,time) {
  if (/^\d{8}_\d{4}_/.test(name) || !Number.isFinite(time)) return name;
  const {year,month,day,hour,minute} = Object.fromEntries(uploadClock.formatToParts(time).map(p=>[p.type,p.value]));
  return year+month+day+'_'+hour+minute+'_'+name;
}
function sourceFolderName(folder) {
  const source = folder.source;
  const time = Date.parse(source?.createdAt);
  if (!Number.isFinite(time)) return folder.name;
  return uploadName(source.originalName || folder.name,time);
}

export function fileFolderSummaries(project, catalog) {
  return buildFileFolders(project,catalog).folders.map(({id,name,assets,at,history}) =>
    ({id,name,at,assetIds:assets.map(asset=>asset.id),historyCount:history.length}));
}

/** Presentation and ZIP directories; original bytes and recorded lineage stay intact. */
export function buildFileFolders(project = {}, catalog = {}) {
  const index = buildSourceFolders(project, catalog), {lineage} = index;
  const nodes = new Map((project.graph?.nodes || []).map(node => [node.id, node]));
  const edges = project.graph?.edges || [];
  const auxiliary = new Set(['prompt', 'attachments', 'context']);
  const helperRoots = new Set(), references = new Set();
  for (const root of lineage.roots) {
    const outgoing = root.provenance === 'original'
      ? [...nodes.values()].filter(node => node.kind === 'media' && node.data.assetId === root.id).flatMap(node => edges.filter(edge => edge.source === node.id))
      : edges.filter(edge => edge.source === root.sourceNode.id);
    const selected = [...nodes.values()].some(node => node.data?.attachmentAssetIds?.includes(root.id));
    const auxiliaryOnly = outgoing.length > 0 && outgoing.every(edge => auxiliary.has(edge.targetHandle));
    const namedReference = root.provenance === 'original' && ['html', 'htm'].includes(root.asset.format)
      && /参考|reference/i.test(root.asset.originalName || root.asset.name || '')
      && !outgoing.some(edge => !auxiliary.has(edge.targetHandle));
    if (root.provenance === 'original' && (auxiliaryOnly || selected && !outgoing.some(edge => !auxiliary.has(edge.targetHandle)) || namedReference)) references.add(root.id);
    if (root.provenance === 'inline' && root.sourceNode.scriptKey === 'text_input'
      && (auxiliaryOnly || !outgoing.length && /提示词/.test(root.nodeLabel))) helperRoots.add(root.id);
  }
  const roots = lineage.roots.filter(root => !references.has(root.id) && !helperRoots.has(root.id));
  const folderByRoot = new Map(), folders = new Map();
  for (const root of roots) {
    const source = index.folderByRoot.get(root.id), original = index.folders.find(folder => folder.id === source);
    if (!original) continue;
    if (!folders.has(source)) folders.set(source, {...original, name:sourceFolderName(original), assets: [], rootIds: []});
    folders.get(source).rootIds.push(root.id);folderByRoot.set(root.id, source);
  }
  const primaryRoots = (nodeId, seen = new Set()) => {
    if (seen.has(nodeId)) return [];
    const next = new Set(seen).add(nodeId), node = nodes.get(nodeId);
    if (!node) return [];
    if (node.kind === 'media') {
      const entry = lineage.entries.get(node.data.assetId);
      return (entry?.rootIds || []).filter(id => folderByRoot.has(id));
    }
    return edges.filter(edge => edge.target === nodeId && (edge.targetHandle || 'input') === 'input')
      .flatMap(edge => primaryRoots(edge.source, next));
  };
  const unresolved = {id: 'unresolved', kind: 'unresolved', name: '来源待确认', source: null, rootIds: [], assets: [], inferredCount: 0};
  for (const entry of lineage.entries.values()) {
    if (references.has(entry.id)) continue;
    if (entry.rootIds.some(id => !folderByRoot.has(id) && !references.has(id) && !helperRoots.has(id))) {
      unresolved.assets.push(entry.asset);continue;
    }
    let rootIds = entry.rootIds.filter(id => folderByRoot.has(id));
    if (helperRoots.has(entry.id)) {
      // A rewired canvas must not move earlier prompt versions to the new input.
      rootIds = (lineage.children.get(entry.id) || []).flatMap(child => child.rootIds.filter(id => folderByRoot.has(id)));
      if (!rootIds.length) rootIds = edges.filter(edge => edge.source === entry.sourceNode.id && auxiliary.has(edge.targetHandle))
        .flatMap(edge => primaryRoots(edge.target));
      if (!rootIds.length) continue;
    }
    const destinations = [...new Set(rootIds.map(id => folderByRoot.get(id)).filter(Boolean))];
    if (!destinations.length) {
      // References and prompt-only histories are available in node configuration.
      if (entry.rootIds.length && entry.rootIds.every(id => references.has(id) || helperRoots.has(id))) {
        if (helperRoots.has(entry.id)) continue;
        const id = `inline:${entry.sourceNode.id || entry.id}`;
        if (!folders.has(id)) folders.set(id, {id, kind: 'inline', name: `独立生成 · ${entry.nodeLabel}`, source: null, rootIds: [], assets: [], inferredCount: 0});
        folders.get(id).assets.push(entry.asset);continue;
      }
      unresolved.assets.push(entry.asset);continue;
    }
    for (const id of destinations) folders.get(id).assets.push(entry.asset);
  }
  if (unresolved.assets.length) folders.set(unresolved.id, unresolved);
  const originalIds = new Set(index.inputs.map(asset => asset.id));
  const assetDirectory = asset => originalIds.has(asset.id) ? 'root'
    : outputDirectory(nodes.get(asset.producerNodeId), asset.outputPort || 'output', asset);
  const baseGroups = new Map(index.folders.flatMap(folder => folder.versionGroups.map(group => [group.id, group])));
  const scope = assets => {
    const ids = new Set(assets.map(asset => asset.id));
    const versionGroups = [...baseGroups.values()].map(group => ({...group, assets: group.assets.filter(asset => ids.has(asset.id)),
      current: group.current.filter(asset => ids.has(asset.id)), history: group.history.filter(asset => ids.has(asset.id))})).filter(group => group.assets.length > 1);
    return {assets, inputs: assets.filter(asset => originalIds.has(asset.id)),
      current: assets.filter(asset => !originalIds.has(asset.id) && index.currentIds.has(asset.id)),
      history: assets.filter(asset => !originalIds.has(asset.id) && !index.currentIds.has(asset.id)),
      previous: assets.filter(asset => index.previousIds.has(asset.id)), generated: assets.filter(asset => !originalIds.has(asset.id)),
      batchCount: new Set(assets.map(asset => asset.runId).filter(Boolean)).size, versionGroups,
      versionGroupByAsset: new Map(versionGroups.flatMap(group => group.assets.map(asset => [asset.id, group.id])))};
  };
  for (const folder of folders.values()) {
    folder.assets.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    Object.assign(folder, scope(folder.assets));
    folder.rootDirectory = scope(folder.assets.filter(asset => assetDirectory(asset) === 'root'));
    folder.processDirectory = scope(folder.assets.filter(asset => assetDirectory(asset) === 'process'));
    folder.at = Math.max(0, ...folder.assets.map(asset => Date.parse(asset.createdAt) || 0));
  }
  const ordered = [...folders.values()].sort((a, b) => Number(a.kind === 'unresolved') - Number(b.kind === 'unresolved') || b.at - a.at);
  const visibleIds = new Set(ordered.flatMap(folder => folder.assets.map(asset => asset.id)));
  return {...index, ...scope(index.assets.filter(asset => visibleIds.has(asset.id))), folders: ordered, folderByRoot, assetDirectory, referenceIds: references,
    groups: index.groups.map(group => ({...group, assets: group.assets.filter(asset => visibleIds.has(asset.id))})).filter(group => group.assets.length)};
}
