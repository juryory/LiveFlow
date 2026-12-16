import {buildAssetLineage} from './asset-lineage.mjs';

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const time = asset => Date.parse(asset.createdAt || '') || 0;
const utf8Length = value => new TextEncoder().encode(value).length;
function truncate(value, maximum) {
  let result = '';
  for (const character of value) {
    if (utf8Length(result + character) > maximum) break;
    result += character;
  }
  return result;
}
function component(value, fallback) {
  const text = String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  return (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(text) ? `_${text}` : text) || fallback;
}
function sourceStem(asset) {
  const name = String(asset?.originalName || asset?.name || '未命名素材');
  const extension = asset?.format && asset.format !== 'url' ? `.${asset.format}` : '';
  return component(extension && name.toLowerCase().endsWith(extension.toLowerCase()) ? name.slice(0, -extension.length) : name, '未命名素材');
}

export function formatArtifactName({sourceName, processLabel, artifactVersion}, asset) {
  const extension = !asset.collection && /^[a-z0-9]{1,12}$/i.test(asset.format || '') ? `.${asset.format.toLowerCase()}` : '';
  const suffix = `_v${artifactVersion}${extension}`;
  const maximum = 230 - utf8Length(suffix) - 1;
  const sourceBudget = Math.floor(maximum * 0.58), processBudget = maximum - sourceBudget;
  const process = component(processLabel, '处理成果');
  const branch = process.match(/（分支\d+）$/)?.[0] || '';
  const processPart = truncate(branch ? process.slice(0, -branch.length) : process, processBudget - utf8Length(branch)) + branch;
  return `${truncate(component(sourceName, '来源未确认'), sourceBudget)}_${processPart}${suffix}`;
}

/** Derive labels only: never rewrite paths, input IDs, recorded provenance, or runtime validity. */
export function buildArtifactNames(project = {}, catalog = {}) {
  const index = buildAssetLineage(project, catalog);
  const assets = project.assets || [];
  const positions = new Map(assets.map((asset, position) => [asset.id, position]));
  const result = new Map();
  const versions = new Map();
  const branches = new Map();
  const ordered = assets.slice().sort((a, b) => time(a) - time(b) || positions.get(a.id) - positions.get(b.id));
  for (const asset of ordered) {
    const entry = index.entries.get(asset.id);
    if (!entry || entry.provenance === 'original') continue;
    const roots = entry.rootIds.map(id => {
      const root = index.entries.get(id);
      const snapshot = asset.sourceSnapshots?.find(item => item.id === id);
      if (root?.provenance === 'inline') return {
        key: `inline:${root.sourceNode.id || root.id}`,
        name: root.asset.processLabel || root.nodeLabel || '独立生成'
      };
      if (root?.provenance === 'original' || snapshot) return {key: `asset:${id}`, name: sourceStem(root?.asset || snapshot)};
      return {key: `missing:${id}`, name: '来源未确认'};
    });
    // Independent generations have new asset IDs on every run. Their stable
    // source identity is the generator node, so repeated executions become v2.
    const origin = entry.provenance === 'inline'
      ? [{key: `inline:${entry.sourceNode.id || entry.id}`, name: '独立生成'}]
      : roots.length ? roots : [{key: 'unresolved', name: '来源未确认'}];
    const groupParts = [origin.map(root => root.key).sort(), entry.sourceNode.id || entry.sourceNode.scriptKey || asset.id];
    let namingGroup = asset.namingGroup || JSON.stringify(groupParts);
    if (entry.outputPort !== 'output') {
      // Keep a frozen group's original source identity, but upgrade secondary
      // outputs produced before port-specific naming to their own sequence.
      let stored;
      try { stored = JSON.parse(asset.namingGroup); } catch (_) { /* Newly generated or legacy unnamed output. */ }
      const identity = Array.isArray(stored) && stored.length >= 2 ? stored.slice(0, 2) : groupParts;
      namingGroup = JSON.stringify([...identity, entry.outputPort]);
    }
    const upgradedPortGroup = entry.outputPort !== 'output' && asset.namingGroup !== namingGroup;
    const producerLabel = asset.producerNode?.label || entry.sourceNode.label || '处理成果';
    const baseProcessLabel = entry.outputLabel ? `${producerLabel} · ${entry.outputLabel}` : producerLabel;
    const branchGroup = JSON.stringify([origin.map(root => root.key).sort(), baseProcessLabel]);
    if (!branches.has(branchGroup)) branches.set(branchGroup, new Map());
    const branchNumbers = branches.get(branchGroup);
    const artifactBranch = positiveInteger(asset.artifactBranch) ? asset.artifactBranch
      : branchNumbers.get(namingGroup) || Math.max(0, ...branchNumbers.values()) + 1;
    branchNumbers.set(namingGroup, artifactBranch);
    const current = versions.get(namingGroup) || 0;
    const artifactVersion = !upgradedPortGroup && positiveInteger(asset.artifactVersion) ? asset.artifactVersion : current + 1;
    versions.set(namingGroup, Math.max(current, artifactVersion));
    const metadata = {
      namingVersion: 1, namingGroup, artifactVersion, artifactBranch,
      originalName: asset.originalName || asset.name || '',
      sourceName: asset.sourceName || origin.map(root => root.name).join('+'),
      processLabel: (!upgradedPortGroup && asset.processLabel) || `${baseProcessLabel}${artifactBranch > 1 ? `（分支${artifactBranch}）` : ''}`,
      namingSource: asset.namingSource || entry.rootProvenance || entry.provenance
    };
    metadata.name = !upgradedPortGroup && asset.namingVersion === 1 && asset.name && positiveInteger(asset.artifactVersion)
      ? asset.name : formatArtifactName(metadata, asset);
    result.set(asset.id, metadata);
  }
  return result;
}

export function serializeArtifactProject(project, catalog = {}) {
  const names = buildArtifactNames(project, catalog);
  const asset = value => ({...value, ...names.get(value.id)});
  return {...project, assets: (project.assets || []).map(asset), runtime: Object.fromEntries(
    Object.entries(project.runtime || {}).map(([nodeId, runtime]) => [nodeId, {...runtime, outputs: (runtime.outputs || []).map(asset)}]))};
}
