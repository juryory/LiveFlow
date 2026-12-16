const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');

const subtitle = '1\n00:00:00,000 --> 00:00:05,000\n删除素材测试保留真实字幕内容。\n';
const media = (id, assetId) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, scriptKey = 'short_subtitle') => ({id, kind: 'script', position: {x: 200, y: 0}, data: {scriptKey}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});

test.before(() => {
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-assets-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-canvas-assets-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads')});
  const project = service.store.create('素材删除测试');
  function upload(name = '真实直播字幕.srt') {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, subtitle);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(subtitle)});
  }
  function update(graph) {
    return service.update(project.id, {graph, revision: service.get(project.id).revision});
  }
  async function run(targetNodeId) {
    service.run(project.id, targetNodeId);
    await service.active.get(project.id).promise;
    return service.get(project.id);
  }
  function remove(assetId, revision = service.get(project.id).revision) {
    return service.deleteAsset(project.id, assetId, {revision});
  }
  function assertNoReferences(result, assetId) {
    assert.ok(!result.assets.some(asset => asset.id === assetId));
    assert.ok(!result.graph.nodes.some(node => node.kind === 'media' && node.data.assetId === assetId));
    for (const resultNode of Object.values(result.runtime)) assert.ok(!(resultNode.outputs || []).some(output => output.id === assetId));
    const ids = new Set(result.graph.nodes.map(node => node.id));
    assert.ok(result.graph.edges.every(connection => ids.has(connection.source) && ids.has(connection.target)));
  }
  return {root, service, project, upload, update, run, remove, assertNoReferences};
}

test('deleting a source removes every media reference and incident edge while preserving unrelated branches', async t => {
  const f = fixture(t);
  const source = f.upload(), unrelated = f.upload('另一场直播.srt');
  f.update({nodes: [media('source1', source.id), media('source2', source.id), media('other', unrelated.id), script('a'), script('a-next'), script('b'), script('c')],
    edges: [edge('source1', 'a'), edge('a', 'a-next'), edge('source2', 'b'), edge('other', 'c')]});
  const complete = await f.run();
  assert.equal(complete.run.status, 'completed');
  const unaffectedOutput = complete.runtime.c.outputs[0].id;
  const sourceFile = f.service.resolvePath(f.project.id, source.relativePath);
  const result = f.remove(source.id);
  f.assertNoReferences(result, source.id);
  assert.ok(!fs.existsSync(sourceFile));
  assert.ok(!result.graph.nodes.some(node => ['source1', 'source2'].includes(node.id)));
  for (const id of ['a', 'a-next', 'b']) assert.equal(result.runtime[id].status, 'stale');
  assert.equal(result.runtime.c.status, 'completed');
  assert.equal(result.runtime.c.outputs[0].id, unaffectedOutput);
  assert.equal(f.service.text(f.project.id, unrelated.id), subtitle);
  assert.deepEqual(f.service.store.get(f.project.id), result);
});

test('deleting generated output clears producer output references and invalidates producer and all downstream consumers', async t => {
  const f = fixture(t);
  const source = f.upload();
  f.update({nodes: [media('source', source.id), script('a'), script('b')], edges: [edge('source', 'a'), edge('a', 'b')]});
  let result = await f.run();
  const generated = result.runtime.a.outputs[0];
  const graph = structuredClone(result.graph);
  graph.nodes.push(media('generated-ref', generated.id), script('c'));
  graph.edges.push(edge('generated-ref', 'c'));
  f.update(graph);
  await f.run('c');
  const generatedFile = f.service.resolvePath(f.project.id, generated.relativePath);
  result = f.remove(generated.id);
  f.assertNoReferences(result, generated.id);
  assert.ok(!fs.existsSync(generatedFile));
  assert.ok(result.graph.nodes.some(node => node.id === 'a'), 'script producer stays on the canvas for rerun');
  assert.deepEqual(result.runtime.a.outputs, []);
  for (const id of ['a', 'b', 'c']) assert.equal(result.runtime[id].status, 'stale');
  assert.equal(f.service.text(f.project.id, source.id), subtitle);
});

test('deleting a historical generated asset preserves the current producer output and completed descendants', async t => {
  const f = fixture(t);
  const source = f.upload();
  f.update({nodes: [media('source', source.id), script('a'), script('b')], edges: [edge('source', 'a'), edge('a', 'b')]});
  const first = await f.run();
  const historical = first.runtime.a.outputs[0];
  const current = await f.run();
  const currentIds = ['a', 'b'].map(id => current.runtime[id].outputs[0].id);
  assert.notEqual(historical.id, currentIds[0]);
  const result = f.remove(historical.id);
  f.assertNoReferences(result, historical.id);
  assert.ok(!fs.existsSync(f.service.resolvePath(f.project.id, historical.relativePath)));
  for (const id of ['a', 'b']) assert.equal(result.runtime[id].status, 'completed');
  assert.deepEqual(['a', 'b'].map(id => result.runtime[id].outputs[0].id), currentIds);
  for (const id of ['a', 'b']) assert.match(f.service.text(f.project.id, result.runtime[id].outputs[0].id), /删除素材测试/);
});

test('deleting a real document collection removes its nested files without deleting source media', async t => {
  const f = fixture(t);
  const source = f.upload();
  f.update({nodes: [media('source', source.id), script('split', 'split_srt')], edges: [edge('source', 'split')]});
  const complete = await f.run();
  const collection = complete.runtime.split.outputs[0];
  assert.equal(collection.collection, true);
  const directory = f.service.resolvePath(f.project.id, collection.relativePath);
  assert.ok(fs.readdirSync(directory).length > 1);
  const result = f.remove(collection.id);
  f.assertNoReferences(result, collection.id);
  assert.ok(!fs.existsSync(directory));
  assert.equal(result.runtime.split.status, 'stale');
  assert.equal(f.service.text(f.project.id, source.id), subtitle);
});

test('deleting a webpage link removes its media references without touching local files', t => {
  const f = fixture(t);
  const local = f.upload();
  const link = f.service.addLink(f.project.id, {url: 'https://example.com/market', name: '市场观察网页'});
  f.update({nodes: [media('webpage', link.id), media('local', local.id)], edges: []});
  const result = f.remove(link.id);
  f.assertNoReferences(result, link.id);
  assert.equal(result.graph.nodes.length, 1);
  assert.equal(result.graph.nodes[0].data.assetId, local.id);
  assert.equal(f.service.text(f.project.id, local.id), subtitle);
});

test('deleting one registration preserves bytes still referenced by another asset', t => {
  const f = fixture(t);
  const first = f.upload();
  const file = f.service.resolvePath(f.project.id, first.relativePath);
  const shared = f.service.addFile(f.project.id, {path: file, originalname: '共享的字幕.srt', size: Buffer.byteLength(subtitle)});
  f.update({nodes: [media('first', first.id), media('shared', shared.id)], edges: []});
  const result = f.remove(first.id);
  f.assertNoReferences(result, first.id);
  assert.equal(f.service.text(f.project.id, shared.id), subtitle);
  assert.ok(result.graph.nodes.some(node => node.id === 'shared'));
});

test('busy projects, stale revisions and unknown assets fail before deleting bytes', t => {
  const f = fixture(t);
  const source = f.upload();
  const staleRevision = f.service.get(f.project.id).revision;
  f.upload('第二份字幕.srt');
  const file = f.service.resolvePath(f.project.id, source.relativePath);
  const before = f.service.store.get(f.project.id);
  assert.throws(() => f.remove(source.id, staleRevision), error => error.status === 409);
  assert.equal(fs.readFileSync(file, 'utf8'), subtitle);
  assert.deepEqual(f.service.store.get(f.project.id), before);
  f.service.active.set(f.project.id, {project: before});
  try { assert.throws(() => f.remove(source.id), error => error.status === 409); }
  finally { f.service.active.delete(f.project.id); }
  assert.throws(() => f.remove('missing-asset'), error => error.status === 404);
  assert.equal(fs.readFileSync(file, 'utf8'), subtitle);
  assert.deepEqual(f.service.store.get(f.project.id), before);
});

test('cross-project identifiers and traversal references cannot remove another file', t => {
  const f = fixture(t);
  const source = f.upload();
  const other = f.service.store.create('其他项目');
  const file = f.service.resolvePath(f.project.id, source.relativePath);
  assert.throws(() => f.service.deleteAsset(other.id, source.id, {revision: other.revision}), error => error.status === 404);
  assert.throws(() => f.service.deleteAsset('../outside', source.id, {revision: 1}), error => error.status === 400);
  assert.throws(() => f.remove('../outside'), error => [400, 404].includes(error.status));
  assert.equal(fs.readFileSync(file, 'utf8'), subtitle);
  assert.ok(f.service.get(f.project.id).assets.some(asset => asset.id === source.id));
});

test('corrupted stored asset paths are rejected without deleting files outside the project', t => {
  const f = fixture(t);
  const outside = path.join(f.service.uploadDir, 'outside.srt');
  fs.mkdirSync(path.dirname(outside), {recursive: true});
  fs.writeFileSync(outside, subtitle);
  const project = f.service.get(f.project.id);
  project.assets.push({id: 'corrupted-asset', name: 'outside.srt', type: 'document', format: 'srt', collection: false, relativePath: '../outside.srt'});
  f.service.store.save(project);
  assert.throws(() => f.remove('corrupted-asset'), error => error.status === 400);
  assert.equal(fs.readFileSync(outside, 'utf8'), subtitle);
  assert.ok(f.service.get(f.project.id).assets.some(asset => asset.id === 'corrupted-asset'));
});

test('a metadata save failure restores the staged file and leaves the durable project untouched', t => {
  const f = fixture(t);
  const source = f.upload();
  f.update({nodes: [media('source', source.id)], edges: []});
  const file = f.service.resolvePath(f.project.id, source.relativePath);
  const before = f.service.store.get(f.project.id);
  const save = f.service.store.save.bind(f.service.store);
  f.service.store.save = () => {throw new Error('模拟元数据写入失败');};
  try { assert.throws(() => f.remove(source.id), /元数据写入失败/); }
  finally { f.service.store.save = save; }
  assert.equal(fs.readFileSync(file, 'utf8'), subtitle);
  assert.deepEqual(f.service.store.get(f.project.id), before);
  const successful = f.remove(source.id);
  f.assertNoReferences(successful, source.id);
  assert.ok(!fs.existsSync(file));
});

test('post-commit cleanup failure reports retained staging bytes without restoring deleted asset metadata', t => {
  const f = fixture(t);
  const source = f.upload();
  const original = f.service.resolvePath(f.project.id, source.relativePath);
  const stagingRoot = path.join(f.service.projectDir(f.project.id), '.deleted') + path.sep;
  const remove = fs.rmSync;
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.resolve(target).startsWith(stagingRoot)) throw Object.assign(new Error('staging file temporarily locked'), {code: 'EPERM'});
    return remove(target, options);
  });
  const result = f.remove(source.id);
  f.assertNoReferences(result, source.id);
  assert.equal(typeof result.deletionWarning, 'string');
  assert.ok(result.deletionWarning.length > 0);
  assert.ok(!fs.existsSync(original));
  const staged = f.service.resolvePath(f.project.id, result.deletionStagingPath);
  assert.ok(path.resolve(staged).startsWith(stagingRoot));
  assert.equal(fs.readFileSync(staged, 'utf8'), subtitle);
  assert.deepEqual(f.service.store.get(f.project.id), result);
});

test('completed upload retries cannot resurrect an asset after explicit deletion', async t => {
  const {Readable} = require('stream');
  const {UploadManager} = require('./uploads');
  const f = fixture(t);
  const uploads = new UploadManager(f.service, {chunkSize: 4});
  const session = uploads.begin(f.project.id, {name: '待删除视频.mp4', size: 4});
  await uploads.writeChunk(f.project.id, session.id, 0, Readable.from([Buffer.from('data')]), 4);
  const asset = uploads.complete(f.project.id, session.id);
  const file = f.service.resolvePath(f.project.id, asset.relativePath);
  f.remove(asset.id);
  assert.ok(!fs.existsSync(file));
  assert.throws(() => uploads.complete(f.project.id, session.id), error => error.status === 404);
  const restarted = new UploadManager(f.service, {chunkSize: 4});
  assert.throws(() => restarted.complete(f.project.id, session.id), error => error.status === 404);
  assert.equal(f.service.get(f.project.id).assets.length, 0);
  assert.ok(!fs.existsSync(file));
});

test('HTTP asset deletion validates revision and removes content from the project API', async t => {
  const express = require('express');
  const {createCanvasRouter} = require('../routes/canvas');
  const f = fixture(t);
  const asset = f.upload();
  f.update({nodes: [media('source', asset.id)], edges: []});
  const app = express();
  app.use(express.json());
  app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  try {
    const revision = f.service.get(f.project.id).revision;
    const send = version => fetch(`${base}/assets/${asset.id}`, {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({revision: version})});
    let response = await send(revision - 1);
    assert.equal(response.status, 409);
    response = await fetch(`${base}/assets/${asset.id}/text`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).content, subtitle);
    response = await send(revision);
    assert.equal(response.status, 200);
    const deleted = await response.json();
    f.assertNoReferences(deleted, asset.id);
    response = await fetch(`${base}/assets/${asset.id}/content`);
    assert.equal(response.status, 404);
    response = await send(deleted.revision);
    assert.equal(response.status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('deleting a source folder removes its source, collections, process files and history in one revision', async t => {
  const f = fixture(t);
  const source = f.upload(), other = f.upload('保留的素材.srt');
  f.update({nodes: [media('source', source.id), script('split', 'split_srt'), script('text', 'full_transcript'), media('other', other.id)],
    edges: [edge('source', 'split'), edge('split', 'text')]});
  await f.run();
  const before = await f.run();
  const {buildFileFolders} = await import('../../shared/file-organization.mjs');
  const folder = buildFileFolders(before).folders.find(item => item.id === `source:${source.id}`);
  assert.ok(folder.history.length > 0);
  assert.ok(folder.processDirectory.assets.length > 0);
  assert.ok(folder.assets.some(asset => asset.collection));
  const files = folder.assets.filter(asset => asset.relativePath).map(asset => f.service.resolvePath(before.id, asset.relativePath));
  const deleted = await f.service.deleteFolder(before.id, folder.id, {revision: before.revision});
  assert.equal(deleted.revision, before.revision + 1);
  assert.deepEqual(deleted.assets.map(asset => asset.id), [other.id]);
  for (const asset of folder.assets) f.assertNoReferences(deleted, asset.id);
  for (const file of files) assert.equal(fs.existsSync(file), false);
  assert.equal(f.service.text(before.id, other.id), subtitle);
  assert.equal(deleted.runtime.split.status, 'stale');
  assert.equal(deleted.runtime.text.status, 'stale');
  assert.equal(buildFileFolders(deleted).folders.some(item => item.id === folder.id), false);
});

test('batch deletion restores every staged file on metadata or later path validation failure', t => {
  const f = fixture(t), first = f.upload(), second = f.upload('第二份字幕.srt');
  const before = f.service.get(f.project.id);
  const save = f.service.store.save.bind(f.service.store);
  f.service.store.save = () => {throw new Error('批量写入失败');};
  try {
    assert.throws(() => f.service.deleteAssets(before.id, [first.id, second.id], {revision: before.revision}), /批量写入失败/);
  } finally {f.service.store.save = save;}
  assert.deepEqual(f.service.get(before.id), before);
  for (const asset of [first, second]) assert.equal(f.service.text(before.id, asset.id), subtitle);
  const corrupted = structuredClone(before);
  corrupted.assets.find(asset => asset.id === second.id).relativePath = '../outside.srt';
  f.service.store.save(corrupted);
  const current = f.service.get(before.id);
  assert.throws(() => f.service.deleteAssets(before.id, [first.id, second.id], {revision: current.revision}), /素材路径无效/);
  assert.equal(f.service.text(before.id, first.id), subtitle);
  assert.deepEqual(f.service.get(before.id), current);
});

test('batch deletion cleans shared bytes once and preserves bytes registered outside the batch', t => {
  const f = fixture(t), source = f.upload();
  let project = f.service.get(f.project.id);
  project.assets.push({...source, id: 'second-registration'}, {...source, id: 'surviving-registration'});
  project = f.service.store.save(project);
  const next = f.service.deleteAssets(project.id, [source.id, 'second-registration'], {revision: project.revision});
  assert.equal(f.service.text(project.id, 'surviving-registration'), subtitle);
  const deleted = f.service.deleteAssets(project.id, ['surviving-registration'], {revision: next.revision});
  assert.equal(deleted.assets.length, 0);
  assert.equal(fs.existsSync(f.service.resolvePath(project.id, source.relativePath)), false);
});

test('HTTP folder deletion rejects running, stale and unknown scopes before changing files', async t => {
  const express = require('express'), {createCanvasRouter} = require('../routes/canvas');
  const f = fixture(t), source = f.upload();
  const before = f.service.get(f.project.id);
  const app = express();app.use(express.json());app.use('/api/canvas', createCanvasRouter({service: f.service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  const endpoint = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${before.id}/file-folders`;
  const send = (folderId, revision = before.revision) => fetch(endpoint, {method: 'DELETE', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({folderId, revision})});
  try {
    assert.equal((await send(`source:${source.id}`, before.revision - 1)).status, 409);
    assert.equal((await send('../outside')).status, 404);
    assert.equal((await send(null)).status, 400);
    f.service.active.set(before.id, {});
    assert.equal((await send(`source:${source.id}`)).status, 409);
    f.service.active.delete(before.id);
    assert.equal(f.service.text(before.id, source.id), subtitle);
    const response = await send(`source:${source.id}`);
    assert.equal(response.status, 200);
    const next = await response.json();
    f.assertNoReferences(next, source.id);
    assert.equal((await send(`source:${source.id}`, next.revision)).status, 404);
  } finally {f.service.active.delete(before.id);await new Promise(resolve => server.close(resolve));}
});

test('reference HTML remains protected after disconnecting and cannot be deleted in a batch', t => {
  const f = fixture(t), reference = f.upload('HTML参考网页.html'), ordinary = f.upload();
  const before = f.service.get(f.project.id);
  assert.throws(() => f.remove(reference.id), error => error.status === 409 && /参考网页已受保护/.test(error.message));
  assert.throws(() => f.service.deleteAssets(before.id, [ordinary.id, reference.id], {revision: before.revision}), /参考网页已受保护/);
  assert.deepEqual(f.service.get(before.id), before);
  for (const asset of [ordinary, reference]) assert.equal(fs.existsSync(f.service.resolvePath(before.id, asset.relativePath)), true);
  assert.equal(f.remove(ordinary.id).assets.length, 1);
});

test('webpages used as auxiliary references are protected while ordinary webpages stay deletable', t => {
  const f = fixture(t), reference = f.upload('style.html'), ordinary = f.upload('普通网页.html');
  f.update({nodes: [media('reference', reference.id), script('writer', 'llm')], edges: [
    {...edge('reference', 'writer'), targetHandle: 'attachments'}
  ]});
  assert.throws(() => f.remove(reference.id), /参考网页已受保护/);
  f.remove(ordinary.id);
  const project = f.service.get(f.project.id);
  project.graph.edges = [];
  project.graph.nodes.find(node => node.id === 'writer').data.attachmentAssetIds = [reference.id];
  f.service.store.save(project);
  assert.throws(() => f.remove(reference.id), /参考网页已受保护/);
  assert.equal(f.service.get(project.id).graph.nodes.find(node => node.id === 'writer').data.attachmentAssetIds[0], reference.id);
});
