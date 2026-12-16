const {catalog} = require('./graph');

function snapshot(asset) {
  if (!asset) return null;
  return Object.fromEntries(['id', 'name', 'type', 'format', 'collection', 'relativePath', 'createdAt', 'updatedAt']
    .filter(key => asset[key] !== undefined).map(key => [key, asset[key]]));
}

/** Record the input actually passed to this execution, never the latest output later. */
async function recordAssetLineage(project, input, asset, node, definition, attachments = []) {
  const {buildAssetLineage} = await import('../../shared/asset-lineage.mjs');
  const index = buildAssetLineage(project, catalog);
  // Accept both the legacy single artifact and the complete port dictionary.
  const supplied = input && !input.id && !Array.isArray(input) ? Object.values(input) : [input];
  const inputs = [...supplied, ...attachments].flat().filter((value, position, values) => value?.id
    && values.findIndex(item => item?.id === value.id) === position);
  const parents = inputs.map(value => index.entries.get(value.id));
  const sourceAssetIds = inputs.length ? [...new Set(parents.flatMap(parent => parent?.rootIds || []))] : [asset.id];
  const uncertain = inputs.length && (parents.some(parent => !parent || ['inferred', 'unknown'].includes(parent.rootProvenance)) || !sourceAssetIds.length);
  return {
    lineageVersion: 1,
    origin: inputs.length ? 'generated' : 'inline',
    inputAssetIds: inputs.map(value => value.id),
    sourceAssetIds,
    sourceLineage: uncertain ? sourceAssetIds.length ? 'inferred' : 'unknown' : 'recorded',
    inputSnapshots: inputs.map(snapshot),
    sourceSnapshots: sourceAssetIds.map(id => snapshot(parents.flatMap(parent => parent?.asset.sourceSnapshots || []).find(source => source.id === id)
      || inputs.find(value => value.id === id) || index.entries.get(id)?.asset || (id === asset.id ? asset : null))).filter(Boolean),
    producerNode: {id: node.id, scriptKey: node.data.scriptKey, label: node.data.label || definition.label}
  };
}

module.exports = {recordAssetLineage};
