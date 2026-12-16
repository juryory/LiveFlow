import {buildAssetLineage} from './asset-lineage.mjs';
import {buildArtifactNames} from './artifact-names.mjs';

const time = asset => Date.parse(asset?.createdAt || '') || 0;
const newestFirst = (a, b) => time(b) - time(a) || (b.artifactVersion || 0) - (a.artifactVersion || 0) || String(a.id).localeCompare(String(b.id));

/** Classify file records without changing names, paths, runtime or lineage. */
export function buildArtifactIndex(project, catalog = {}) {
  const assets = project?.assets || [];
  const lineage = buildAssetLineage(project, catalog);
  const entries = [...lineage.entries.values()];
  const currentIds = new Set(entries.filter(entry => entry.isCurrent).map(entry => entry.id));
  const previousIds = new Set(entries.filter(entry => entry.isPrevious).map(entry => entry.id));
  const inputs = entries.filter(entry => entry.provenance === 'original').map(entry => entry.asset).sort(newestFirst);
  const inputIds = new Set(inputs.map(asset => asset.id));
  const generated = assets.filter(asset => !inputIds.has(asset.id));
  const current = generated.filter(asset => currentIds.has(asset.id)).sort(newestFirst);
  const history = generated.filter(asset => !currentIds.has(asset.id)).sort(newestFirst);
  const previous = history.filter(asset => previousIds.has(asset.id));
  const source = asset => {
    const entry = lineage.entries.get(asset.id);
    return {label: entry?.provenance === 'original' ? '原始导入' : entry?.nodeLabel || '来源节点未记录', removed: Boolean(entry?.sourceNode.removed)};
  };
  const byRun = new Map();
  for (const asset of history) {
    const id = asset.runId || '__unassigned__';
    if (!byRun.has(id)) byRun.set(id, {id, assets: [], at: null});
    const group = byRun.get(id);
    group.assets.push(asset);
    if (time(asset) > (Date.parse(group.at || '') || 0)) group.at = asset.createdAt;
  }
  return {assets, inputs, generated, current, history, previous, currentIds, previousIds, lineage, source,
    groups: [...byRun.values()].sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0)),
    batchCount: new Set(generated.map(asset => asset.runId).filter(Boolean)).size};
}

/** One source folder contains all its files; repeated process outputs get a subfolder. */
export function buildSourceFolders(project, catalog = {}) {
  const index = buildArtifactIndex(project, catalog);
  const names = buildArtifactNames(project, catalog);
  const {lineage} = index;
  const folders = new Map(), folderByRoot = new Map();
  for (const root of lineage.roots) {
    const independent = root.provenance === 'inline';
    const producer = project?.graph?.nodes?.find(node => node.id === root.sourceNode.id);
    const outgoing = (project?.graph?.edges || []).filter(edge => edge.source === root.sourceNode.id);
    const promptOnly = independent && (producer?.data?.scriptKey || root.asset.producerNode?.scriptKey) === 'text_input'
      && outgoing.length > 0 && outgoing.every(edge => edge.targetHandle === 'prompt');
    const id = independent ? `inline:${root.sourceNode.id || root.id}${root.outputPort !== 'output' ? `:${root.outputPort}` : ''}` : `source:${root.id}`;
    if (!folders.has(id)) folders.set(id, {id, kind: independent ? 'inline' : 'source',
      name: independent ? `${promptOnly ? '提示词' : '独立生成'} · ${root.nodeLabel}` : root.asset.name || '未命名素材',
      source: independent ? null : root.asset, rootIds: [], assets: [], inferredCount: 0});
    folders.get(id).rootIds.push(root.id);
    folderByRoot.set(root.id, id);
  }
  const unresolved = {id: 'unresolved', kind: 'unresolved', name: '来源待确认', source: null, rootIds: [], assets: [], inferredCount: 0};
  for (const entry of lineage.entries.values()) {
    const known = entry.rootIds.length && entry.rootIds.every(id => folderByRoot.has(id));
    const destinations = known ? [...new Set(entry.rootIds.map(id => folderByRoot.get(id)))].map(id => folders.get(id)) : [unresolved];
    for (const folder of destinations) {
      folder.assets.push(entry.asset);
      if (entry.provenance === 'inferred' || entry.rootProvenance === 'inferred') folder.inferredCount += 1;
    }
  }
  if (unresolved.assets.length) folders.set(unresolved.id, unresolved);
  const originalIds = new Set(index.inputs.map(asset => asset.id));
  for (const folder of folders.values()) {
    folder.assets.sort(newestFirst);
    folder.inputs = folder.assets.filter(asset => originalIds.has(asset.id));
    folder.current = folder.assets.filter(asset => !originalIds.has(asset.id) && index.currentIds.has(asset.id));
    folder.history = folder.assets.filter(asset => !originalIds.has(asset.id) && !index.currentIds.has(asset.id));
    folder.previous = folder.history.filter(asset => index.previousIds.has(asset.id));
    folder.generated = folder.assets.filter(asset => !originalIds.has(asset.id));
    folder.at = Math.max(0, ...folder.assets.map(time));
    folder.batchCount = new Set(folder.generated.map(asset => asset.runId).filter(Boolean)).size;
    const groups = new Map();
    for (const asset of folder.generated) {
      const metadata = names.get(asset.id);
      // A missing producer cannot be merged just because two filenames look alike.
      const key = metadata?.namingGroup || `unassigned:${asset.id}`;
      if (!groups.has(key)) groups.set(key, {id: `versions:${key}`, name: metadata?.processLabel || index.source(asset).label,
        processLabel: metadata?.processLabel || index.source(asset).label, assets: []});
      groups.get(key).assets.push(asset);
    }
    folder.versionGroups = [...groups.values()].filter(group => group.assets.length > 1).map(group => {
      group.assets.sort(newestFirst);
      return {...group, latest: group.assets[0], current: group.assets.filter(asset => index.currentIds.has(asset.id)),
        history: group.assets.filter(asset => !index.currentIds.has(asset.id)), at: Math.max(...group.assets.map(time))};
    }).sort((a, b) => b.at - a.at || a.name.localeCompare(b.name, 'zh-CN'));
    folder.versionGroupByAsset = new Map(folder.versionGroups.flatMap(group => group.assets.map(asset => [asset.id, group.id])));
    folder.singleAssets = folder.assets.filter(asset => !folder.versionGroupByAsset.has(asset.id));
  }
  const ordered = [...folders.values()].sort((a, b) => Number(a.kind === 'unresolved') - Number(b.kind === 'unresolved')
    || b.at - a.at || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
  return {...index, folders: ordered, folderByRoot};
}
