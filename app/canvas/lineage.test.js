const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {executeScript} = require('./adapters');

let buildAssetLineage;
test.before(async () => {
  ({buildAssetLineage} = await import('../../shared/asset-lineage.mjs'));
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});
const text = '1\n00:00:00,000 --> 00:00:05,000\n一二三四五六七八九十，关注长期变化。\n';
const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, scriptKey = 'short_subtitle') => ({id, kind: 'script', position: {x: 100, y: 0}, data: {scriptKey}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});

function fixture(t, execute) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-lineage-'));
  t.after(() => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(directory).startsWith('liveflow-lineage-'));
    fs.rmSync(directory, {recursive: true, force: true});
  });
  const options = {dataDir: path.join(directory, 'data'), uploadDir: path.join(directory, 'uploads'), ...(execute ? {execute} : {})};
  const service = new CanvasService(options);
  const project = service.store.create('Lineage test');
  const file = path.join(service.projectDir(project.id), 'assets', 'source.srt');
  fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text);
  const source = service.addFile(project.id, {path: file, originalname: 'source.srt', size: Buffer.byteLength(text)});
  const update = graph => service.update(project.id, {graph, revision: service.get(project.id).revision});
  const run = async start => {
    service.run(project.id, undefined, start);
    await service.active.get(project.id).promise;
    const result = service.get(project.id);
    assert.equal(result.run.status, 'completed', result.run.error);
    return result;
  };
  return {service, project, source, options, update, run};
}

test('real chained outputs record actual input versions and original source across partial reruns', async t => {
  const f = fixture(t);
  f.update({nodes: [media('source', f.source.id), script('a'), script('b')], edges: [edge('source', 'a'), edge('a', 'b')]});
  const first = await f.run();
  const a = first.runtime.a.outputs[0], b = first.runtime.b.outputs[0];
  assert.deepEqual(a.inputAssetIds, [f.source.id]);
  assert.deepEqual(b.inputAssetIds, [a.id]);
  assert.deepEqual(b.sourceAssetIds, [f.source.id]);
  assert.equal(b.sourceLineage, 'recorded');
  assert.equal(b.inputSnapshots[0].relativePath, a.relativePath);
  assert.equal(b.producerNode.scriptKey, 'short_subtitle');
  const second = await f.run('b');
  const replacement = second.runtime.b.outputs[0];
  assert.notEqual(replacement.runId, a.runId);
  assert.deepEqual(replacement.inputAssetIds, [a.id], 'partial rerun must reference reused older upstream');
  assert.deepEqual(replacement.sourceAssetIds, [f.source.id]);
  const index = buildAssetLineage(second);
  assert.deepEqual(index.children.get(a.id).map(entry => entry.id), [b.id, replacement.id]);
  assert.equal(index.entries.get(b.id).isCurrent, false);
  assert.equal(index.entries.get(replacement.id).isCurrent, true);
  assert.deepEqual(new CanvasService(f.options).get(f.project.id), second);
});

test('generated media reinserted in the canvas retains its original root', async t => {
  const f = fixture(t);
  f.update({nodes: [media('source', f.source.id), script('a')], edges: [edge('source', 'a')]});
  const first = await f.run();
  const a = first.runtime.a.outputs[0];
  f.update({nodes: [...first.graph.nodes, media('reinserted', a.id), script('b')], edges: [...first.graph.edges, edge('reinserted', 'b')]});
  const second = await f.run('b');
  const b = second.runtime.b.outputs[0];
  assert.deepEqual(b.inputAssetIds, [a.id]);
  assert.deepEqual(b.sourceAssetIds, [f.source.id]);
  assert.deepEqual(buildAssetLineage(second).roots.map(entry => entry.id), [f.source.id]);
});

test('input snapshots and producer names survive source edits and later graph renames', async t => {
  const f = fixture(t);
  const node = script('a'); node.data.label = 'Original processing name';
  f.update({nodes: [media('source', f.source.id), node], edges: [edge('source', 'a')]});
  const first = await f.run();
  const a = first.runtime.a.outputs[0], originalPath = f.source.relativePath;
  f.service.editText(f.project.id, f.source.id, text + '\n');
  const changed = f.service.get(f.project.id);
  changed.graph.nodes.find(node => node.id === 'a').data.label = 'Renamed processing node';
  f.update(changed.graph);
  const persisted = f.service.get(f.project.id);
  const old = persisted.assets.find(asset => asset.id === a.id);
  assert.notEqual(persisted.assets.find(asset => asset.id === f.source.id).relativePath, originalPath);
  assert.equal(old.inputSnapshots[0].relativePath, originalPath);
  assert.equal(buildAssetLineage(persisted).entries.get(a.id).nodeLabel, 'Original processing name');
});

test('inline generation is an explicit independent root and its downstream keeps that root', async t => {
  const f = fixture(t, async args => {
    if (args.key !== 'llm') return executeScript(args);
    const file = path.join(args.workDir, 'output.md'); fs.writeFileSync(file, '# Inline result');
    return {path: file, name: 'output.md', type: 'document', format: 'md', collection: false};
  });
  const llm = script('llm', 'llm'); llm.data.parameters = {text: 'Create text'};
  f.update({nodes: [llm, script('html', 'render_html')], edges: [edge('llm', 'html')]});
  const result = await f.run();
  const generated = result.runtime.llm.outputs[0], html = result.runtime.html.outputs[0];
  assert.deepEqual(generated.inputAssetIds, []);
  assert.deepEqual(generated.sourceAssetIds, [generated.id]);
  assert.equal(generated.origin, 'inline');
  assert.deepEqual(html.inputAssetIds, [generated.id]);
  assert.deepEqual(html.sourceAssetIds, [generated.id]);
  assert.equal(buildAssetLineage(result).entries.get(generated.id).provenance, 'inline');
});

function legacyProject() {
  return {graph: {nodes: [media('source', 'raw'), script('a'), script('b')], edges: [edge('source', 'a'), edge('a', 'b')]}, runtime: {}, assets: [
    {id: 'raw', name: 'A.mp4'},
    {id: 'a1', producerNodeId: 'a', runId: 'first'},
    {id: 'b1', producerNodeId: 'b', runId: 'first'},
    {id: 'b2', producerNodeId: 'b', runId: 'second'}
  ]};
}

test('single-source legacy membership is explicitly inferred without fabricating reused input versions', () => {
  const project = legacyProject(), index = buildAssetLineage(project);
  assert.equal(index.entries.get('a1').provenance, 'inferred');
  assert.deepEqual(index.entries.get('b1').parentIds, ['a1']);
  assert.deepEqual(index.entries.get('b2').parentIds, []);
  assert.deepEqual(index.entries.get('b2').rootIds, ['raw']);
  assert.equal(index.entries.get('b2').relation, 'root-only');
  assert.ok(index.children.get('raw').some(entry => entry.id === 'b2'));
  assert.equal(index.unresolved.length, 0);
});

test('ambiguous multi-source legacy outputs and removed producers stay unassigned', () => {
  const project = legacyProject(); project.assets.push({id: 'other', name: 'B.mp4'});
  let index = buildAssetLineage(project);
  assert.deepEqual(index.unresolved.map(entry => entry.id), ['a1', 'b1', 'b2']);
  project.assets.pop(); project.graph.nodes = project.graph.nodes.filter(node => node.id !== 'b');
  index = buildAssetLineage(project);
  assert.ok(index.unresolved.some(entry => entry.id === 'b1'));
  assert.equal(index.entries.get('b1').sourceNode.removed, true);
});

test('recorded missing source IDs do not get reassigned to another surviving original source', () => {
  const project = legacyProject();
  project.assets = [{id: 'other', name: 'B.mp4'}, {id: 'derived', lineageVersion: 1, inputAssetIds: ['deleted'], sourceAssetIds: ['deleted'], producerNodeId: 'a', runId: 'old'}];
  const index = buildAssetLineage(project), entry = index.entries.get('derived');
  assert.deepEqual(entry.rootIds, ['deleted']);
  assert.deepEqual(entry.missingRootIds, ['deleted']);
  assert.equal(index.unresolved[0].id, 'derived');
  assert.equal(index.children.get('other').length, 0);
});

test('recorded direct inputs do not turn inferred roots into confirmed roots', () => {
  const project = legacyProject();
  project.assets.push({id: 'new', producerNodeId: 'b', runId: 'new', lineageVersion: 1,
    inputAssetIds: ['a1'], sourceAssetIds: ['raw'], sourceLineage: 'inferred'});
  project.assets.push({id: 'damaged', origin: 'generated', lineageVersion: 1, inputAssetIds: []});
  const index = buildAssetLineage(project), entry = index.entries.get('new');
  assert.equal(entry.provenance, 'recorded');
  assert.equal(entry.rootProvenance, 'inferred');
  assert.match(entry.reason, /历史推断/);
  assert.ok(!index.roots.some(root => root.id === 'damaged'));
  assert.ok(index.unresolved.some(entry => entry.id === 'damaged'));
});

test('deleting an intermediate input keeps recorded surviving descendants visible beneath their original root', () => {
  const project = {graph: {nodes: [], edges: []}, runtime: {}, assets: [
    {id: 'raw', name: 'A.mp4'},
    {id: 'child', producerNodeId: 'b', runId: 'run', lineageVersion: 1,
      inputAssetIds: ['deleted-middle'], sourceAssetIds: ['raw'], sourceLineage: 'recorded'},
    {id: 'grandchild', producerNodeId: 'c', runId: 'run', lineageVersion: 1,
      inputAssetIds: ['child'], sourceAssetIds: ['raw'], sourceLineage: 'recorded'}
  ]};
  const index = buildAssetLineage(project), child = index.entries.get('child');
  assert.deepEqual(child.parentIds, ['deleted-middle'], 'the missing actual parent must not be rewritten');
  assert.equal(child.relation, 'source-only');
  assert.equal(child.rootProvenance, 'recorded');
  assert.deepEqual(index.children.get('raw').map(entry => entry.id), ['child']);
  assert.deepEqual(index.children.get('child').map(entry => entry.id), ['grandchild']);
  assert.equal(index.unresolved.length, 0);
});

test('recorded and legacy asset cycles do not recurse forever or create false original roots', () => {
  const project = {assets: [{id: 'a', producerNodeId: 's', lineageVersion: 1, inputAssetIds: ['b']}, {id: 'b', producerNodeId: 's', lineageVersion: 1, inputAssetIds: ['a']}], graph: {nodes: [], edges: []}, runtime: {}};
  assert.equal(buildAssetLineage(project).unresolved.length, 2);
  project.assets = [{id: 'raw'}, {id: 'old', producerNodeId: 's', runId: 'old'}];
  project.graph = {nodes: [media('again', 'old'), script('s')], edges: [edge('again', 's')]};
  const index = buildAssetLineage(project);
  assert.equal(index.entries.get('old').provenance, 'unknown');
  assert.deepEqual(index.roots.map(entry => entry.id), ['raw']);
});
