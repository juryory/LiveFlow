const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {UploadManager} = require('./uploads');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-project-lifecycle-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-project-lifecycle-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'),
    execute: async () => assert.fail('project lifecycle must never execute scripts')});
  const project = service.store.create('直播流程');
  const write = (relative, text = relative) => {
    const file = service.resolvePath(project.id, relative);
    fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text, 'utf8');
    return file;
  };
  function add(name) {
    const file = write(path.join('assets', name));
    return service.addFile(project.id, {path: file, originalname: name, size: fs.statSync(file).size});
  }
  const source = add('原始字幕.srt'), unused = add('未连接文档.txt');
  const current = service.get(project.id);
  const derived = {id: 'derived', name: '可复用字幕.srt', type: 'document', format: 'srt', collection: false,
    relativePath: 'runs/history/output.srt', size: 8, createdAt: new Date().toISOString(), runId: 'history', producerNodeId: 'first',
    lineageVersion: 1, inputAssetIds: [source.id], sourceAssetIds: [source.id], producerNode: {id: 'first'}};
  write(derived.relativePath, 'generated-input');
  const old = {...derived, id: 'old-unused', name: '旧版字幕.srt', relativePath: 'runs/history/old.srt'};
  write(old.relativePath);
  current.assets.push(derived, old);
  current.graph = {nodes: [
    {id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId: source.id}},
    {id: 'first', kind: 'script', position: {x: 350, y: 0}, data: {scriptKey: 'short_subtitle', label: '短字幕规则', parameters: {maxChars: 8}}},
    {id: 'derived-input', kind: 'media', position: {x: 0, y: 340}, data: {assetId: derived.id}},
    {id: 'second', kind: 'script', position: {x: 350, y: 340}, data: {scriptKey: 'short_subtitle', parameters: {maxChars: 12}}}
  ], edges: [
    {id: 'e1', source: 'source', target: 'first', sourceHandle: 'output', targetHandle: 'input'},
    {id: 'e2', source: 'derived-input', target: 'second', sourceHandle: 'output', targetHandle: 'input'}
  ]};
  current.runtime = {first: {status: 'completed', outputs: [derived]}};
  current.run = {id: 'history', status: 'completed'};
  current.template = {key: 'live', includeLongImage: false};
  service.store.save(current);
  return {root, service, project: service.get(project.id), source, unused, derived, write, add};
}

test('duplicate preserves the graph and parameters, retains inputs, and starts without runtime or history', t => {
  const f = fixture(t), before = f.service.get(f.project.id);
  const next = f.service.duplicateProject(f.project.id, {revision: before.revision});
  assert.equal(next.name, '直播流程 · 副本');
  assert.notEqual(next.id, before.id);
  assert.equal(next.revision, 1);
  assert.deepEqual(next.template, before.template);
  assert.deepEqual(next.runtime, {}); assert.equal(next.run, null);
  assert.equal(next.assets.length, 3);
  assert.ok(!next.assets.some(asset => asset.name === '旧版字幕.srt'));
  assert.deepEqual(next.graph.edges, before.graph.edges);
  for (const node of next.graph.nodes) {
    const previous = before.graph.nodes.find(item => item.id === node.id);
    assert.deepEqual(node.position, previous.position);
    if (node.kind === 'script') assert.deepEqual(node.data.parameters, previous.data.parameters);
    else assert.notEqual(node.data.assetId, previous.data.assetId);
  }
  for (const asset of next.assets) {
    const original = before.assets.find(item => item.name === asset.name);
    assert.notEqual(asset.id, original.id);
    for (const field of ['runId', 'producerNodeId', 'producerNode', 'lineageVersion', 'inputAssetIds', 'sourceAssetIds']) assert.equal(asset[field], undefined);
    const target = f.service.resolvePath(next.id, asset.relativePath), source = f.service.resolvePath(before.id, original.relativePath);
    assert.equal(fs.statSync(target).ino, fs.statSync(source).ino);
    assert.deepEqual(fs.readFileSync(target), fs.readFileSync(source));
  }
  assert.deepEqual(f.service.get(before.id), before);
});

test('duplicate keeps webpage references and safely hard-links nested document collection files', t => {
  const f = fixture(t);
  f.service.addLink(f.project.id, {url: 'https://example.com/reference', name: '参考网页'});
  const p = f.service.get(f.project.id);
  f.write('assets/collection/metadata.json', '{"segments":[]}'); f.write('assets/collection/nested/字幕.srt', 'nested');
  p.assets.push({id: 'collection', name: '字幕集合', type: 'document', format: 'srt', collection: true, size: 1, relativePath: 'assets/collection'});
  f.service.store.save(p);
  const copy = f.service.duplicateProject(p.id, {name: '另一场直播', revision: p.revision});
  assert.equal(copy.name, '另一场直播');
  assert.equal(copy.assets.find(asset => asset.name === '参考网页').url, 'https://example.com/reference');
  const collection = copy.assets.find(asset => asset.collection);
  const original = f.service.resolvePath(p.id, 'assets/collection/nested/字幕.srt');
  const target = path.join(f.service.resolvePath(copy.id, collection.relativePath), 'nested', '字幕.srt');
  assert.equal(fs.statSync(original).ino, fs.statSync(target).ino);
});

test('deleting either project preserves independently linked inputs in the other project', t => {
  const f = fixture(t);
  const copy = f.service.duplicateProject(f.project.id, {revision: f.project.revision});
  const firstResult = f.service.deleteProject(copy.id, {revision: copy.revision});
  assert.deepEqual(firstResult, {deletedId: copy.id});
  assert.throws(() => f.service.get(copy.id), error => error.status === 404);
  assert.ok(fs.existsSync(f.service.resolvePath(f.project.id, f.source.relativePath)));
  const second = f.service.duplicateProject(f.project.id, {revision: f.project.revision});
  f.service.deleteProject(f.project.id, {revision: f.project.revision});
  assert.throws(() => f.service.get(f.project.id), error => error.status === 404);
  for (const asset of second.assets) assert.ok(fs.existsSync(f.service.resolvePath(second.id, asset.relativePath)));
  assert.ok(!fs.existsSync(f.service.projectDir(f.project.id)));
});

test('running projects and stale revisions cannot be duplicated or deleted', t => {
  const f = fixture(t);
  for (const method of ['duplicateProject', 'deleteProject']) {
    assert.throws(() => f.service[method](f.project.id, {revision: f.project.revision - 1}), error => error.status === 409);
    f.service.active.set(f.project.id, {project: f.project});
    assert.throws(() => f.service[method](f.project.id, {revision: f.project.revision}), error => error.status === 409);
    f.service.active.delete(f.project.id);
  }
  assert.equal(f.service.store.list().length, 1);
});

test('failed hard links roll back only the attempted duplicate without copying source bytes', t => {
  const f = fixture(t), before = f.service.get(f.project.id);
  const directories = fs.readdirSync(f.service.uploadDir);
  t.mock.method(fs, 'linkSync', () => {throw Object.assign(new Error('cross-device'), {code: 'EXDEV'});});
  t.mock.method(fs, 'copyFileSync', () => assert.fail('large media must never be duplicated as fallback'));
  assert.throws(() => f.service.duplicateProject(before.id, {revision: before.revision}), /硬链接失败/);
  assert.deepEqual(f.service.get(before.id), before);
  assert.equal(f.service.store.list().length, 1);
  assert.deepEqual(fs.readdirSync(f.service.uploadDir), directories);
});

test('a persistence failure after writing a duplicate removes its new metadata and files', t => {
  const f = fixture(t), save = f.service.store.save.bind(f.service.store);
  const directories = fs.readdirSync(f.service.uploadDir), before = f.service.get(f.project.id);
  t.mock.method(f.service.store, 'save', project => {save(project); throw new Error('模拟保存失败');});
  assert.throws(() => f.service.duplicateProject(before.id, {revision: before.revision}), /模拟保存失败/);
  assert.deepEqual(f.service.get(before.id), before);
  assert.equal(f.service.store.list().length, 1);
  assert.deepEqual(fs.readdirSync(f.service.uploadDir), directories);
});

test('a failed metadata deletion commit restores the original project files and metadata', t => {
  const f = fixture(t), rename = fs.renameSync.bind(fs), before = f.service.get(f.project.id);
  const metadata = f.service.store.file(before.id);
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (source === metadata) throw new Error('模拟记录提交失败');
    return rename(source, target);
  });
  assert.throws(() => f.service.deleteProject(before.id, {revision: before.revision}), /模拟记录提交失败/);
  assert.deepEqual(f.service.get(before.id), before);
  assert.ok(fs.existsSync(f.service.resolvePath(before.id, f.source.relativePath)));
});

test('a cleanup failure reports a warning while the project remains logically deleted', t => {
  const f = fixture(t), remove = fs.rmSync.bind(fs);
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (target.includes('.deleted-projects')) throw new Error('模拟文件占用');
    return remove(target, options);
  });
  const result = f.service.deleteProject(f.project.id, {revision: f.project.revision});
  assert.equal(result.deletedId, f.project.id); assert.match(result.warning, /暂未清理/);
  assert.equal(f.service.store.list().length, 0);
  assert.throws(() => f.service.get(f.project.id), error => error.status === 404);
});

test('path escapes and symbolic directory junctions are rejected before copy or delete', t => {
  const f = fixture(t), original = f.service.get(f.project.id);
  const bad = structuredClone(original); bad.assets[0].relativePath = '../outside.srt'; f.service.store.save(bad);
  assert.throws(() => f.service.duplicateProject(bad.id, {revision: bad.revision}), /路径无效/);
  f.service.store.save(original);
  const external = path.join(f.root, 'external'); fs.mkdirSync(external); fs.writeFileSync(path.join(external, 'keep.txt'), 'keep');
  const alias = path.join(f.service.projectDir(original.id), 'external-junction'); fs.symlinkSync(external, alias, 'junction');
  assert.throws(() => f.service.deleteProject(original.id, {revision: original.revision}), /符号链接/);
  assert.equal(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8'), 'keep');
  assert.ok(fs.existsSync(f.service.store.file(original.id)));
});

test('HTTP lifecycle routes reject active uploads and return the expected duplicate and deletion responses', async t => {
  const f = fixture(t), express = require('express'), {createCanvasRouter} = require('../routes/canvas');
  const uploads = new UploadManager(f.service), app = express(); app.use(express.json());
  app.use('/api/canvas', createCanvasRouter({service: f.service, uploads}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  const request = (url, method, body) => fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  uploads.locks.add(`${f.project.id}:uploading`);
  let response = await request(`${base}/duplicate`, 'POST', {revision: f.project.revision}); assert.equal(response.status, 409);
  response = await request(base, 'DELETE', {revision: f.project.revision}); assert.equal(response.status, 409);
  uploads.locks.clear();
  response = await request(`${base}/duplicate`, 'POST', {revision: f.project.revision}); assert.equal(response.status, 201);
  const copy = await response.json(); assert.notEqual(copy.id, f.project.id); assert.equal(copy.run, null);
  response = await request(base.replace(f.project.id, copy.id), 'DELETE', {revision: copy.revision});
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), {deletedId: copy.id});
});
