const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Readable} = require('stream');
const {CanvasService} = require('./service');
const {UploadManager} = require('./uploads');

function fixture(t, limits = {maxFileSize: 1024, chunkSize: 4}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-upload-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-canvas-upload-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads')});
  const project = service.store.create('大文件上传测试');
  const manager = new UploadManager(service, limits);
  const bytes = Buffer.from('abcdefghij');
  const begin = (metadata = {}) => manager.begin(project.id, {name: '直播.mp4', size: bytes.length, lastModified: 12345, ...metadata});
  const chunk = (session, offset, buffer) => manager.writeChunk(project.id, session.id, offset, Readable.from([buffer]), buffer.length);
  return {root, service, project, manager, bytes, begin, chunk, limits};
}

test('streamed chunks become one correctly typed asset with exact original bytes', async t => {
  const f = fixture(t);
  const session = await f.begin();
  assert.equal(session.offset, 0);
  assert.equal(session.size, f.bytes.length);
  assert.equal(session.chunkSize, 4);
  for (let offset = 0; offset < f.bytes.length; offset += 4) {
    await f.chunk(session, offset, f.bytes.subarray(offset, offset + 4));
    assert.equal((await f.manager.get(f.project.id, session.id)).offset, Math.min(offset + 4, f.bytes.length));
  }
  const asset = await f.manager.complete(f.project.id, session.id);
  assert.equal(asset.type, 'video');
  assert.equal(asset.name, '直播.mp4');
  assert.equal(asset.size, f.bytes.length);
  const stored = f.service.resolvePath(f.project.id, asset.relativePath);
  assert.deepEqual(fs.readFileSync(stored), f.bytes);
  assert.equal(f.service.get(f.project.id).assets.length, 1);
});

test('a new upload manager resumes the durable acknowledged offset', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const restarted = new UploadManager(f.service, f.limits);
  assert.equal((await restarted.get(f.project.id, session.id)).offset, 4);
  await restarted.writeChunk(f.project.id, session.id, 4, Readable.from([f.bytes.subarray(4, 8)]), 4);
  await restarted.writeChunk(f.project.id, session.id, 8, Readable.from([f.bytes.subarray(8)]), 2);
  const asset = await restarted.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes);
});

test('restart ignores and truncates an uncommitted tail left by process interruption', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const partial = path.join(f.service.projectDir(f.project.id), '.uploads', `${session.id}.part`);
  fs.appendFileSync(partial, Buffer.from('uncommitted-data'));
  const restarted = new UploadManager(f.service, f.limits);
  assert.equal((await restarted.get(f.project.id, session.id)).offset, 4);
  assert.equal(fs.statSync(partial).size, 4);
  await restarted.writeChunk(f.project.id, session.id, 4, Readable.from([f.bytes.subarray(4, 8)]), 4);
  await restarted.writeChunk(f.project.id, session.id, 8, Readable.from([f.bytes.subarray(8)]), 2);
  const asset = await restarted.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes);
});

test('duplicate chunks and skipped offsets do not move progress or corrupt data', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  for (const offset of [0, 6]) {
    await assert.rejects(() => Promise.resolve().then(() => f.chunk(session, offset, Buffer.from('XXXX'))), error => error.status === 409);
    assert.equal((await f.manager.get(f.project.id, session.id)).offset, 4);
  }
  await f.chunk(session, 4, f.bytes.subarray(4, 8));
  await f.chunk(session, 8, f.bytes.subarray(8));
  const asset = await f.manager.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes);
});

test('an interrupted streamed chunk rolls back partial bytes and permits an exact retry', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const interrupted = Readable.from((async function* () {
    yield Buffer.from('XX');
    throw new Error('网络中断');
  })());
  await assert.rejects(() => f.manager.writeChunk(f.project.id, session.id, 4, interrupted, 4));
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 4);
  await f.chunk(session, 4, f.bytes.subarray(4, 8));
  await f.chunk(session, 8, f.bytes.subarray(8));
  const asset = await f.manager.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes);
});

test('short and oversized streamed chunks are rejected without acknowledging wrong progress', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await assert.rejects(() => f.manager.writeChunk(f.project.id, session.id, 0, Readable.from([Buffer.from('ab')]), 4));
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 0);
  await assert.rejects(() => f.manager.writeChunk(f.project.id, session.id, 0, Readable.from([Buffer.from('abcde')]), 4));
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 0);
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 4);
});

test('incomplete finalization fails and completed finalization is idempotent across restart', async t => {
  const f = fixture(t);
  const session = await f.begin({size: 4});
  await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)), /未|完整|完成|不足/);
  assert.equal(f.service.get(f.project.id).assets.length, 0);
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const first = await f.manager.complete(f.project.id, session.id);
  const again = await f.manager.complete(f.project.id, session.id);
  const restarted = new UploadManager(f.service, f.limits);
  const afterRestart = await restarted.complete(f.project.id, session.id);
  assert.equal(again.id, first.id);
  assert.equal(afterRestart.id, first.id);
  assert.equal(f.service.get(f.project.id).assets.length, 1);
});

test('registration failure after the final rename retains all uploaded bytes for retry', async t => {
  const f = fixture(t);
  const session = await f.begin({size: 4});
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const addFile = f.service.addFile.bind(f.service);
  let failOnce = true;
  f.service.addFile = (...args) => {
    if (failOnce) {failOnce = false; throw Object.assign(new Error('temporary registration failure'), {code: 'ENOSPC'});}
    return addFile(...args);
  };
  await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)), error => error.status === 507);
  assert.equal(f.service.get(f.project.id).assets.length, 0);
  const restarted = new UploadManager(f.service, f.limits);
  assert.equal((await restarted.get(f.project.id, session.id)).offset, 4);
  const asset = await restarted.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes.subarray(0, 4));
  assert.equal(f.service.get(f.project.id).assets.length, 1);
  await restarted.cancel(f.project.id, session.id);
  assert.ok(fs.existsSync(f.service.resolvePath(f.project.id, asset.relativePath)), 'cancel after completion must not delete the registered asset');
});

test('manifest commit failure after asset registration does not create duplicates on retry', async t => {
  const f = fixture(t);
  const session = await f.begin({size: 4});
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  const save = f.manager.save.bind(f.manager);
  f.manager.save = (projectId, state) => {
    if (state.status === 'completed') throw new Error('process interrupted before manifest commit');
    return save(projectId, state);
  };
  await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)), /interrupted/);
  const registered = f.service.get(f.project.id).assets;
  assert.equal(registered.length, 1);
  const restarted = new UploadManager(f.service, f.limits);
  const asset = await restarted.complete(f.project.id, session.id);
  assert.equal(asset.id, registered[0].id);
  assert.equal(f.service.get(f.project.id).assets.length, 1);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes.subarray(0, 4));
});

test('cancel removes uploaded partial bytes and prevents completion', async t => {
  const f = fixture(t);
  const session = await f.begin();
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  await f.manager.cancel(f.project.id, session.id);
  await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)));
  assert.equal(f.service.get(f.project.id).assets.length, 0);
  const files = fs.readdirSync(f.service.projectDir(f.project.id), {recursive: true, withFileTypes: true}).filter(entry => entry.isFile());
  // Session metadata may be retained, but there must be no partial media bytes.
  assert.ok(files.every(entry => path.extname(entry.name) === '.json'));
});

test('metadata supports a declared 12 GiB video without allocating file contents', async t => {
  const f = fixture(t, {});
  const declared = 12 * 1024 ** 3;
  const session = await f.begin({size: declared});
  assert.equal(session.size, declared);
  assert.equal(session.offset, 0);
  assert.equal(session.chunkSize, 8 * 1024 ** 2);
  assert.equal((await f.manager.get(f.project.id, session.id)).size, declared);
  await f.manager.cancel(f.project.id, session.id);
});

test('unsupported extensions, invalid sizes and the configured maximum fail before registration', async t => {
  const f = fixture(t);
  for (const metadata of [{name: 'script.exe'}, {size: -1}, {size: 0}, {size: NaN}, {size: 1.5}, {size: 1025}]) {
    await assert.rejects(() => Promise.resolve().then(() => f.begin(metadata)));
  }
  assert.equal(f.service.get(f.project.id).assets.length, 0);
});

test('sessions remain project-scoped and reject traversal identifiers', async t => {
  const f = fixture(t);
  const session = await f.begin();
  const other = f.service.store.create('另一个项目');
  await assert.rejects(() => Promise.resolve().then(() => f.manager.get(other.id, session.id)));
  await assert.rejects(() => Promise.resolve().then(() => f.manager.get(f.project.id, '../outside')));
  await assert.rejects(() => Promise.resolve().then(() => f.manager.begin('../project', {name: 'video.mp4', size: 4})));
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 0);
});

test('concurrent writes to one session are locked until the first stream settles', async t => {
  const f = fixture(t);
  const session = await f.begin({size: 4});
  let release, entered;
  const started = new Promise(resolve => {entered = resolve;});
  const gate = new Promise(resolve => {release = resolve;});
  const stream = Readable.from((async function* () {
    entered();
    await gate;
    yield f.bytes.subarray(0, 4);
  })());
  const pending = f.manager.writeChunk(f.project.id, session.id, 0, stream, 4);
  await started;
  await assert.rejects(() => f.chunk(session, 0, Buffer.from('XXXX')), error => error.status === 409);
  await assert.rejects(() => Promise.resolve().then(() => f.manager.cancel(f.project.id, session.id)), error => error.status === 409);
  await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)), error => error.status === 409);
  release();
  await pending;
  assert.equal((await f.manager.get(f.project.id, session.id)).offset, 4);
  const asset = await f.manager.complete(f.project.id, session.id);
  assert.deepEqual(fs.readFileSync(f.service.resolvePath(f.project.id, asset.relativePath)), f.bytes.subarray(0, 4));
});

test('finalization respects project run locks and can be retried when idle', async t => {
  const f = fixture(t);
  const session = await f.begin({size: 4});
  await f.chunk(session, 0, f.bytes.subarray(0, 4));
  f.service.active.set(f.project.id, {project: f.service.get(f.project.id)});
  try {
    await assert.rejects(() => Promise.resolve().then(() => f.manager.complete(f.project.id, session.id)), error => error.status === 409);
  } finally { f.service.active.delete(f.project.id); }
  const asset = await f.manager.complete(f.project.id, session.id);
  assert.equal(asset.size, 4);
  assert.equal(f.service.get(f.project.id).assets.length, 1);
});

test('HTTP binary chunks bypass JSON parsing, expose resume offsets and register exact bytes', async t => {
  const express = require('express');
  const {createCanvasRouter} = require('../routes/canvas');
  const f = fixture(t);
  const app = express();
  app.use(express.json({limit: '3mb'}));
  app.use('/api/canvas', createCanvasRouter({service: f.service, uploads: f.manager}));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/projects/${f.project.id}`;
  try {
    let response = await fetch(`${base}/uploads`, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: '直播.mp4', size: f.bytes.length, lastModified: 12345})
    });
    assert.equal(response.status, 201);
    const session = await response.json();
    response = await fetch(`${base}/uploads/${session.id}?offset=0`, {
      method: 'PUT', headers: {'Content-Type': 'text/plain'}, body: 'abcd'
    });
    assert.equal(response.status, 415);
    const send = (offset, buffer) => fetch(`${base}/uploads/${session.id}?offset=${offset}`, {
      method: 'PUT', headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(buffer.length)},
      body: Readable.from([buffer.subarray(0, 1), buffer.subarray(1)]), duplex: 'half'
    });
    response = await send(0, f.bytes.subarray(0, 4));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).offset, 4);
    response = await send(0, f.bytes.subarray(0, 4));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).offset, 4);
    response = await fetch(`${base}/uploads/${session.id}`);
    assert.equal((await response.json()).offset, 4);
    response = await send(4, f.bytes.subarray(4, 8));
    assert.equal(response.status, 200);
    response = await send(8, f.bytes.subarray(8));
    assert.equal(response.status, 200);
    response = await fetch(`${base}/uploads/${session.id}/complete`, {method: 'POST'});
    assert.equal(response.status, 201);
    const asset = await response.json();
    assert.equal(asset.size, f.bytes.length);
    response = await fetch(`${base}/assets/${asset.id}/content`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.bytes);
    response = await fetch(`${base}/uploads/${session.id}/complete`, {method: 'POST'});
    assert.equal((await response.json()).id, asset.id);
    assert.equal(f.service.get(f.project.id).assets.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
