const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {catalog} = require('./graph');

let buildArtifactNames, serializeArtifactProject, buildResultGraph, buildSourceFolders;
test.before(async () => {
  ({buildArtifactNames, serializeArtifactProject} = await import('../../shared/artifact-names.mjs'));
  ({buildResultGraph} = await import('../../web/src/canvas/result-graph-model.mjs'));
  ({buildSourceFolders} = await import('../../shared/artifact-folders.mjs'));
});

const ids = entries => entries.map(entry => entry.id).sort();
const node = (id, scriptKey = 'llm', label = 'Draft operator') => ({id, kind: 'script', position: {x: 200, y: 0},
  data: {scriptKey, label, parameters: {}}});
const original = () => ({id: 'raw', name: 'Notes.txt', type: 'document', format: 'txt', origin: 'import',
  relativePath: 'assets/notes.txt', createdAt: '2026-11-10T00:00:00Z'});
const portLabel = (key, port) => catalog.scripts.find(script => script.key === key).outputs.find(output => output.id === port).label;

function generated(id, port = 'output', index = 1, overrides = {}) {
  const producer = overrides.producerNodeId || 'writer';
  const scriptKey = overrides.producerNode?.scriptKey || 'llm';
  const format = {context: 'json', transcript: 'json', text: 'txt'}[port] || 'md';
  return {id, name: `${id}.${format}`, type: 'document', format, collection: false,
    ...(port !== undefined ? {outputPort: port} : {}), producerNodeId: producer,
    producerNode: {id: producer, scriptKey, label: 'Draft operator'}, runId: `run-${index}`,
    lineageVersion: 1, origin: 'generated', inputAssetIds: ['raw'], sourceAssetIds: ['raw'], sourceLineage: 'recorded',
    createdAt: new Date(Date.UTC(2026, 10, 10, 0, index)).toISOString(), relativePath: `runs/${id}.${format}`,
    ...overrides};
}

function serviceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-multi-output-names-'));
  t.after(() => {
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(resolved).startsWith('liveflow-multi-output-names-'));
    fs.rmSync(resolved, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: async args => {
      const outputs = [['output', 'md'], ['context', 'json']].map(([outputPort, format]) => {
        const file = path.join(args.workDir, `${outputPort}.${format}`);
        fs.writeFileSync(file, format === 'json' ? '{"messages":[]}' : 'Mock generated draft');
        return {path: file, name: path.basename(file), type: 'document', format, collection: false, outputPort};
      });
      return {outputs};
    }});
  const project = service.createProject({name: 'Multi-output naming mock'});
  const sourceFile = path.join(service.projectDir(project.id), 'assets', 'notes.txt');
  fs.mkdirSync(path.dirname(sourceFile), {recursive: true});fs.writeFileSync(sourceFile, 'Locally written source notes');
  const source = service.addFile(project.id, {path: sourceFile, originalname: 'Notes.txt', size: fs.statSync(sourceFile).size});
  service.update(project.id, {revision: service.get(project.id).revision, graph: {
    nodes: [{id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId: source.id}}, node('writer')],
    edges: [{id: 'source-writer', source: 'source', target: 'writer', sourceHandle: 'output', targetHandle: 'input'}],
  }});
  const run = async () => {
    service.run(project.id, undefined, 'writer');await service.active.get(project.id).promise;
    const result = service.get(project.id);
    assert.equal(result.run.status, 'completed', result.run.error);
    return result;
  };
  return {root, service, project, source, run};
}

test('real service keeps per-port version counters and preserves the deleted secondary high-water mark', async t => {
  const f = serviceFixture(t);
  const first = await f.run(), firstOutputs = first.runtime.writer.outputs;
  const main1 = firstOutputs.find(asset => asset.outputPort === 'output');
  const context1 = firstOutputs.find(asset => asset.outputPort === 'context');
  assert.equal(main1.artifactVersion, 1);assert.equal(context1.artifactVersion, 1);
  assert.equal(context1.artifactBranch, 1, 'a secondary output is its own version sequence, not another branch');
  assert.notEqual(main1.namingGroup, context1.namingGroup);
  assert.equal(main1.processLabel, 'Draft operator');
  assert.ok(context1.processLabel.includes(portLabel('llm', 'context')));
  assert.equal(main1.namingGroup, JSON.stringify([[`asset:${f.source.id}`], 'writer']));

  const second = await f.run(), secondOutputs = second.runtime.writer.outputs;
  const main2 = secondOutputs.find(asset => asset.outputPort === 'output');
  const context2 = secondOutputs.find(asset => asset.outputPort === 'context');
  assert.equal(main2.artifactVersion, 2);assert.equal(context2.artifactVersion, 2);
  assert.equal(main2.namingGroup, main1.namingGroup);assert.equal(context2.namingGroup, context1.namingGroup);
  f.service.deleteAsset(f.project.id, context2.id, {revision: second.revision});
  const afterDelete = f.service.get(f.project.id);
  assert.ok(!afterDelete.assets.some(asset => asset.id === context2.id));
  assert.equal(afterDelete.artifactVersions[context2.namingGroup], 2);
  const third = await f.run();
  for (const asset of third.runtime.writer.outputs) {
    assert.equal(asset.artifactVersion, 3, `${asset.outputPort} must advance its own persisted counter`);
    assert.deepEqual(asset.inputAssetIds, [f.source.id]);
    assert.ok(fs.statSync(f.service.resolvePath(f.project.id, asset.relativePath)).isFile());
  }
});

test('legacy default outputs share their original naming group while ASR secondary ports each begin at v1', () => {
  const legacy = generated('legacy-main', 'output', 1);delete legacy.outputPort;
  const explicit = generated('explicit-main', 'output', 2);
  const asrLabel = catalog.scripts.find(script => script.key === 'asr').label;
  const asr = (id, port, format) => generated(id, port, 3, {format, producerNodeId: 'asr',
    producerNode: {id: 'asr', scriptKey: 'asr', label: asrLabel}});
  const asrMain = asr('asr-srt', 'output', 'srt'), asrText = asr('asr-txt', 'text', 'txt');
  const asrTranscript = asr('asr-json', 'transcript', 'json');
  const project = {assets: [original(), legacy, explicit, asrMain, asrText, asrTranscript],
    graph: {nodes: [node('writer'), node('asr', 'asr', asrLabel)], edges: []}, runtime: {}};
  const before = structuredClone(project), names = buildArtifactNames(project, catalog);
  assert.equal(names.get(legacy.id).namingGroup, JSON.stringify([['asset:raw'], 'writer']));
  assert.equal(names.get(explicit.id).namingGroup, names.get(legacy.id).namingGroup);
  assert.equal(names.get(legacy.id).artifactVersion, 1);assert.equal(names.get(explicit.id).artifactVersion, 2);
  assert.equal(names.get(explicit.id).processLabel, 'Draft operator');
  assert.equal(names.get(asrMain.id).processLabel, asrLabel);
  assert.equal(names.get(asrMain.id).namingGroup, JSON.stringify([['asset:raw'], 'asr']));
  for (const asset of [asrMain, asrText, asrTranscript]) assert.equal(names.get(asset.id).artifactVersion, 1);
  assert.equal(names.get(asrText.id).artifactBranch, 1);assert.equal(names.get(asrTranscript.id).artifactBranch, 1);
  assert.equal(new Set([asrMain, asrText, asrTranscript].map(asset => names.get(asset.id).namingGroup)).size, 3);
  assert.ok(names.get(asrText.id).processLabel.includes(portLabel('asr', 'text')));
  assert.ok(names.get(asrTranscript.id).processLabel.includes(portLabel('asr', 'transcript')));
  const index = buildResultGraph(project, catalog, 'raw').index;
  assert.equal(index.entries.get(legacy.id).outputPort, 'output');
  assert.equal(index.entries.get(legacy.id).sourceNode.outputPort, 'output');
  assert.equal(index.entries.get(asrText.id).outputPort, 'text');
  assert.deepEqual(index.entries.get(asrTranscript.id).parentAssetIds, ['raw']);
  assert.deepEqual(project, before);
});

test('current result nodes and historical versions remain separate per port without substituting recorded input IDs', () => {
  const main1 = generated('main-1', 'output', 1), context1 = generated('context-1', 'context', 1);
  const main2 = generated('main-2', 'output', 2), context2 = generated('context-2', 'context', 2);
  const child = generated('child', 'output', 3, {producerNodeId: 'child', inputAssetIds: [context1.id],
    producerNode: {id: 'child', scriptKey: 'llm', label: 'Child operator'}});
  const project = {assets: [original(), main1, context1, main2, context2, child],
    graph: {nodes: [node('writer'), node('child')], edges: []}, runtime: {
      writer: {status: 'completed', outputs: [main2, context2]}, child: {status: 'completed', outputs: [child]},
    }};
  const before = structuredClone(project), model = buildResultGraph(project, catalog, 'raw');
  assert.deepEqual(ids(model.current), ['child', 'context-2', 'main-2']);
  assert.deepEqual(ids(model.nodes), ['child', 'context-1', 'context-2', 'main-2', 'raw']);
  assert.deepEqual(ids(model.historyFor(main2.id).versions), ['main-1', 'main-2']);
  assert.deepEqual(ids(model.historyFor(context2.id).versions), ['context-1', 'context-2']);
  assert.deepEqual(model.index.entries.get(child.id).parentIds, [context1.id]);
  const childInputs = model.edges.filter(edge => edge.target === child.id && edge.data.kind === 'input');
  assert.deepEqual(childInputs.map(edge => edge.source), [context1.id]);
  assert.ok(!model.edges.some(edge => edge.source === context2.id && edge.target === child.id));
  assert.ok(!model.historyFor(main2.id).derivedEntries.some(entry => entry.id === child.id));
  assert.ok(model.historyFor(context2.id).derivedEntries.some(entry => entry.id === child.id));
  assert.deepEqual(project, before);
});

test('inline output ports keep separate independent histories and source-folder version groups', () => {
  const inline = (id, port, version) => generated(id, port, version, {origin: 'inline', inputAssetIds: [], sourceAssetIds: [id]});
  const main1 = inline('inline-main-1', 'output', 1), context1 = inline('inline-context-1', 'context', 1);
  const main2 = inline('inline-main-2', 'output', 2), context2 = inline('inline-context-2', 'context', 2);
  const project = {assets: [main1, context1, main2, context2], graph: {nodes: [node('writer')], edges: []},
    runtime: {writer: {status: 'completed', outputs: [main2, context2]}}};
  const before = structuredClone(project), names = buildArtifactNames(project, catalog);
  assert.equal(names.get(main1.id).artifactVersion, 1);assert.equal(names.get(main2.id).artifactVersion, 2);
  assert.equal(names.get(context1.id).artifactVersion, 1);assert.equal(names.get(context2.id).artifactVersion, 2);
  assert.notEqual(names.get(main1.id).namingGroup, names.get(context1.id).namingGroup);
  const model = buildResultGraph(project, catalog, main2.id);
  assert.deepEqual(ids(model.historyFor(main2.id).independentVersions), [main1.id]);
  assert.deepEqual(ids(model.historyFor(context2.id).independentVersions), [context1.id]);
  assert.deepEqual(ids(model.historyFor(main2.id).versions), [main2.id]);
  assert.deepEqual(ids(model.historyFor(context2.id).versions), [context2.id]);
  const folders = buildSourceFolders(project, catalog).folders;
  const mainFolder = folders.find(folder => folder.id === 'inline:writer');
  const contextFolder = folders.find(folder => folder.id === 'inline:writer:context');
  assert.ok(mainFolder);assert.ok(contextFolder);
  assert.deepEqual(ids(mainFolder.assets), [main1.id, main2.id]);
  assert.deepEqual(ids(contextFolder.assets), [context1.id, context2.id]);
  assert.equal(mainFolder.versionGroups.length, 1);assert.equal(contextFolder.versionGroups.length, 1);
  const mainGroup = mainFolder.versionGroups[0], contextGroup = contextFolder.versionGroups[0];
  assert.notEqual(mainGroup.id, contextGroup.id);
  assert.deepEqual(ids(mainGroup.assets), [main1.id, main2.id]);
  assert.deepEqual(ids(contextGroup.assets), [context1.id, context2.id]);
  assert.equal(mainGroup.processLabel, 'Draft operator');
  assert.ok(contextGroup.processLabel.includes(portLabel('llm', 'context')));
  assert.deepEqual(project, before);
});

test('read views repair frozen secondary mixed groups while preserving frozen default output metadata', () => {
  const mixedGroup = JSON.stringify([['asset:raw'], 'writer']);
  const frozen = (id, port, version) => generated(id, port, version, {namingVersion: 1, namingGroup: mixedGroup,
    artifactVersion: version, artifactBranch: 1, processLabel: 'Draft operator', sourceName: 'Notes',
    name: `Notes_Draft operator_v${version}.${port === 'context' ? 'json' : 'md'}`});
  const main1 = frozen('frozen-main-1', 'output', 1), context1 = frozen('frozen-context-1', 'context', 2);
  delete main1.outputPort;
  const main2 = frozen('frozen-main-2', 'output', 3), context2 = frozen('frozen-context-2', 'context', 4);
  const project = {assets: [original(), main1, context1, main2, context2], graph: {nodes: [node('writer')], edges: []},
    runtime: {writer: {status: 'completed', outputs: [main2, context2]}}};
  const before = structuredClone(project), names = buildArtifactNames(project, catalog);
  for (const asset of [main1, main2]) {
    const metadata = names.get(asset.id);
    assert.equal(metadata.namingGroup, mixedGroup);
    assert.equal(metadata.artifactVersion, asset.artifactVersion);
    assert.equal(metadata.processLabel, asset.processLabel);
    assert.equal(metadata.name, asset.name);
  }
  assert.notEqual(names.get(context1.id).namingGroup, mixedGroup);
  assert.equal(names.get(context1.id).namingGroup, names.get(context2.id).namingGroup);
  assert.equal(names.get(context1.id).artifactVersion, 1);assert.equal(names.get(context2.id).artifactVersion, 2);
  assert.ok(names.get(context1.id).processLabel.includes(portLabel('llm', 'context')));
  assert.match(names.get(context1.id).name, /_v1\.json$/);
  assert.match(names.get(context2.id).name, /_v2\.json$/);
  const view = serializeArtifactProject(project, catalog);
  const runtimeContext = view.runtime.writer.outputs.find(asset => asset.id === context2.id);
  const assetContext = view.assets.find(asset => asset.id === context2.id);
  assert.equal(runtimeContext.artifactVersion, 2);assert.equal(assetContext.artifactVersion, 2);
  assert.equal(runtimeContext.name, assetContext.name);assert.equal(runtimeContext.namingGroup, assetContext.namingGroup);
  assert.equal(runtimeContext.relativePath, context2.relativePath);
  assert.deepEqual(runtimeContext.inputAssetIds, context2.inputAssetIds);
  assert.deepEqual(runtimeContext.sourceAssetIds, context2.sourceAssetIds);
  const folder = buildSourceFolders(project, catalog).folders.find(folder => folder.id === 'source:raw');
  assert.equal(folder.versionGroups.length, 2);
  assert.deepEqual(project, before, 'read-only correction cannot rewrite stored names, groups or versions');
});
