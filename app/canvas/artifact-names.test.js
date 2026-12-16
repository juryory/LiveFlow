const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const {CanvasService} = require('./service');
const {catalog} = require('./graph');
const {createCanvasRouter} = require('../routes/canvas');
let buildArtifactNames, serializeArtifactProject, formatArtifactName;
test.before(async () => {
  ({buildArtifactNames, serializeArtifactProject, formatArtifactName} = await import('../../shared/artifact-names.mjs'));
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});
const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, label = '音频降噪', key = 'short_subtitle') => ({id, kind: 'script', position: {x: 100, y: 0}, data: {scriptKey: key, label}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
const generated = (id, producerNodeId, root = 'raw', extra = {}) => ({id, name: 'output.mp3', format: 'mp3', type: 'audio',
  producerNodeId, producerNode: {id: producerNodeId, label: producerNodeId === 'a' ? '音频降噪' : '语音识别'}, runId: id,
  lineageVersion: 1, inputAssetIds: [root], sourceAssetIds: [root], sourceLineage: 'recorded', ...extra});

test('artifact names follow the original source and node, with independent versions for each processing step', () => {
  const p = {assets: [{id: 'raw', name: '直播回放.mp4', format: 'mp4'}, generated('a1', 'a'), generated('b1', 'b'), generated('a2', 'a')],
    graph: {nodes: [script('a'), script('b')], edges: []}, runtime: {a: {status: 'completed', outputs: [{id: 'a2', name: 'output.mp3'}]}}};
  const before = structuredClone(p);
  const names = buildArtifactNames(p, catalog);
  assert.equal(names.get('a1').name, '直播回放_音频降噪_v1.mp3');
  assert.equal(names.get('a2').name, '直播回放_音频降噪_v2.mp3');
  assert.equal(names.get('b1').name, '直播回放_语音识别_v1.mp3');
  const view = serializeArtifactProject(p, catalog);
  assert.equal(view.runtime.a.outputs[0].name, view.assets.find(asset => asset.id === 'a2').name);
  assert.equal(view.assets[0].name, '直播回放.mp4');
  assert.equal(view.assets[1].originalName, 'output.mp3');
  assert.deepEqual(p, before, 'presentation cannot mutate paths, lineage or stored names');
});

test('recorded producer snapshots survive graph renames and missing sources use their recorded original names', () => {
  const asset = generated('a1', 'a', 'gone', {sourceSnapshots: [{id: 'gone', name: '原始录播.mp4', format: 'mp4'}]});
  const project = {assets: [asset], graph: {nodes: [script('a', '后来改名')], edges: []}};
  assert.equal(buildArtifactNames(project, catalog).get('a1').name, '原始录播_音频降噪_v1.mp3');
});

test('same-label branches receive readable stable branch numbers while keeping per-node versions', () => {
  const second = generated('a2-1', 'a2', 'raw', {producerNode: {id: 'a2', label: '音频降噪'}});
  const p = {assets: [{id: 'raw', name: 'A.mp4', format: 'mp4'}, generated('a1', 'a'), second, generated('a2', 'a')]};
  const names = buildArtifactNames(p, catalog);
  assert.equal(names.get('a1').name, 'A_音频降噪_v1.mp3');
  assert.equal(names.get('a2-1').name, 'A_音频降噪（分支2）_v1.mp3');
  assert.equal(names.get('a2').name, 'A_音频降噪_v2.mp3');
  Object.assign(second, names.get('a2-1'));
  p.assets = [p.assets[0], second, generated('third', 'a3', 'raw', {producerNode: {id: 'a3', label: '音频降噪'}})];
  const afterDelete = buildArtifactNames(p, catalog);
  assert.equal(afterDelete.get('a2-1').name, 'A_音频降噪（分支2）_v1.mp3');
  assert.equal(afterDelete.get('third').name, 'A_音频降噪（分支3）_v1.mp3');
});

test('legacy single-source names are derived without changing inferred lineage and ambiguous assets stay unresolved', () => {
  const p = {assets: [{id: 'raw', name: 'A.mp4', format: 'mp4'}, {id: 'a1', name: 'output.mp3', format: 'mp3', producerNodeId: 'a', runId: 'old'}],
    graph: {nodes: [media('source', 'raw'), script('a')], edges: [edge('source', 'a')]}};
  assert.equal(buildArtifactNames(p, catalog).get('a1').name, 'A_音频降噪_v1.mp3');
  assert.equal(buildArtifactNames(p, catalog).get('a1').namingSource, 'inferred');
  p.assets.push({id: 'other', name: 'B.mp4', format: 'mp4'});
  const ambiguous = buildArtifactNames(p, catalog).get('a1');
  assert.equal(ambiguous.name, '来源未确认_音频降噪_v1.mp3');
  assert.equal(ambiguous.namingSource, 'unknown');
  assert.equal(p.assets[1].sourceAssetIds, undefined);
});

test('independent prompt runs share a node version sequence and downstream results keep a stable generator identity', () => {
  const inline = id => generated(id, 'llm', id, {name: 'output.md', type: 'document', format: 'md', inputAssetIds: [], origin: 'inline',
    producerNode: {id: 'llm', label: '研报摘要', scriptKey: 'llm'}});
  const p = {assets: [inline('i1'), generated('h1', 'html', 'i1', {format: 'html'}), inline('i2'), generated('h2', 'html', 'i2', {format: 'html'})],
    graph: {nodes: [script('llm', '研报摘要', 'llm'), script('html', '文章转网页', 'render_html')], edges: []}};
  const names = buildArtifactNames(p, catalog);
  assert.equal(names.get('i1').name, '独立生成_研报摘要_v1.md');
  assert.equal(names.get('i2').name, '独立生成_研报摘要_v2.md');
  assert.equal(names.get('h1').sourceName, '研报摘要');
  assert.equal(names.get('h2').artifactVersion, 2);
});

test('collection names represent folders and preserve format; filenames remove path syntax and stay within byte limits', () => {
  const p = {assets: [{id: 'raw', name: 'A.srt', format: 'srt'}, generated('collection', 'a', 'raw', {collection: true, format: 'srt'})]};
  assert.equal(buildArtifactNames(p, catalog).get('collection').name, 'A_音频降噪_v1');
  const safe = formatArtifactName({sourceName: '../CON/市场'.repeat(60), processLabel: '章节:生成?'.repeat(60), artifactVersion: 123}, {format: 'md'});
  assert.ok(!/[<>:"/\\|?*\u0000-\u001f]/.test(safe));
  assert.ok(Buffer.byteLength(safe) <= 230);
  assert.match(safe, /_v123\.md$/);
  const other = formatArtifactName({sourceName: '../CON/市场'.repeat(60), processLabel: '另一处理流程', artifactVersion: 123}, {format: 'md'});
  assert.notEqual(safe, other, 'long source filenames must never hide the processing label');
  const branch = formatArtifactName({sourceName: '素材'.repeat(80), processLabel: `${'流程'.repeat(80)}（分支22）`, artifactVersion: 1}, {format: 'md'});
  assert.match(branch, /（分支22）_v1\.md$/);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-artifact-names-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-artifact-names-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'upload')});
  const project = service.createProject({name: 'Naming QA'});
  const content = '1\n00:00:00,000 --> 00:00:02,000\n关注长期价值。\n';
  const file = path.join(service.projectDir(project.id), 'assets', 'source.srt');
  fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, content);
  const source = service.addFile(project.id, {path: file, originalname: '直播回放.srt', size: Buffer.byteLength(content)});
  const node = script('a', '短视频逐字稿');
  service.update(project.id, {revision: service.get(project.id).revision, graph: {nodes: [media('source', source.id), node], edges: [edge('source', 'a')]}});
  const run = async () => {service.run(project.id, undefined, 'a'); await service.active.get(project.id).promise; return service.get(project.id);};
  return {root, service, project, source, run};
}

test('new runs persist frozen names, retain physical paths, and deleted versions never reuse a version number', async t => {
  const f = fixture(t);
  let result = await f.run();
  const first = result.runtime.a.outputs[0];
  assert.equal(first.name, '直播回放_短视频逐字稿_v1.srt');
  assert.equal(first.originalName, 'output.srt');
  assert.equal(path.basename(first.relativePath), 'output.srt');
  result = await f.run();
  const second = result.runtime.a.outputs[0];
  assert.equal(second.name, '直播回放_短视频逐字稿_v2.srt');
  f.service.deleteAsset(f.project.id, second.id, {revision: result.revision});
  result = await f.run();
  assert.equal(result.runtime.a.outputs[0].name, '直播回放_短视频逐字稿_v3.srt');
  assert.equal(fs.existsSync(f.service.resolvePath(f.project.id, first.relativePath)), true);
  assert.equal(result.assets.find(asset => asset.id === f.source.id).name, '直播回放.srt');
});

test('HTTP project snapshots and downloads use the same derived legacy name without rewriting the stored record', async t => {
  const f = fixture(t);
  const result = await f.run();
  const output = result.runtime.a.outputs[0];
  const raw = structuredClone(result);
  const stored = raw.assets.find(asset => asset.id === output.id);
  for (const key of ['namingVersion', 'namingGroup', 'artifactVersion', 'artifactBranch', 'sourceName', 'processLabel', 'namingSource', 'originalName']) delete stored[key];
  stored.name = 'output.srt'; raw.runtime.a.outputs = [{...stored}];
  f.service.store.save(raw);
  const app = express(); app.use(express.json()); app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  const snapshot = await (await fetch(base)).json();
  assert.equal(snapshot.runtime.a.outputs[0].name, '直播回放_短视频逐字稿_v1.srt');
  const download = await fetch(`${base}/assets/${output.id}/content?download=1`);
  assert.equal(download.status, 200);
  assert.ok(decodeURIComponent(download.headers.get('content-disposition')).includes('直播回放_短视频逐字稿_v1.srt'));
  assert.equal(f.service.get(f.project.id).assets.find(asset => asset.id === output.id).name, 'output.srt');
  assert.equal(f.service.get(f.project.id).assets.find(asset => asset.id === output.id).relativePath, output.relativePath);
});

test('deleting an old legacy version freezes survivor names atomically and later runs continue after the high-water version', async t => {
  const f = fixture(t);
  const first = (await f.run()).runtime.a.outputs[0];
  const result = await f.run();
  const second = result.runtime.a.outputs[0];
  const legacy = structuredClone(result);
  delete legacy.artifactVersions;
  for (const asset of legacy.assets.filter(asset => asset.producerNodeId)) {
    for (const key of ['namingVersion', 'namingGroup', 'artifactVersion', 'artifactBranch', 'sourceName', 'processLabel', 'namingSource', 'originalName']) delete asset[key];
    asset.name = 'output.srt';
  }
  legacy.runtime.a.outputs = [{...legacy.assets.find(asset => asset.id === second.id)}];
  f.service.store.save(legacy);
  const app = express(); app.use(express.json()); app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  const response = await fetch(`${base}/assets/${first.id}`, {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({revision: legacy.revision})});
  assert.equal(response.status, 200);
  const after = await response.json();
  assert.equal(after.assets.find(asset => asset.id === second.id).name, '直播回放_短视频逐字稿_v2.srt');
  assert.equal(after.runtime.a.outputs[0].name, '直播回放_短视频逐字稿_v2.srt');
  assert.equal(f.service.get(f.project.id).assets.find(asset => asset.id === second.id).artifactVersion, 2);
  const next = await f.run();
  assert.equal(next.runtime.a.outputs[0].name, '直播回放_短视频逐字稿_v3.srt');
});

test('renaming a legacy producer through the API preserves the old process name in its historical outputs', async t => {
  const f = fixture(t);
  const result = await f.run();
  const output = result.runtime.a.outputs[0];
  const legacy = structuredClone(result);
  const asset = legacy.assets.find(asset => asset.id === output.id);
  for (const key of ['namingVersion', 'namingGroup', 'artifactVersion', 'artifactBranch', 'sourceName', 'processLabel', 'namingSource', 'originalName']) delete asset[key];
  delete asset.producerNode;
  asset.name = 'output.srt'; legacy.runtime.a.outputs = [{...asset}];
  f.service.store.save(legacy);
  const app = express(); app.use(express.json()); app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  const graph = structuredClone(legacy.graph); graph.nodes.find(node => node.id === 'a').data.label = '新流程名称';
  const response = await fetch(base, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({revision: legacy.revision, graph,
    artifactNames: [{id: asset.id, name: 'client-overridden.srt'}]})});
  assert.equal(response.status, 200);
  const next = await response.json();
  assert.equal(next.assets.find(item => item.id === output.id).name, '直播回放_短视频逐字稿_v1.srt');
  assert.equal(next.runtime.a.outputs[0].name, '直播回放_短视频逐字稿_v1.srt');
});
