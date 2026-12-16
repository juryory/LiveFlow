const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const yauzl = require('yauzl');
const {PassThrough} = require('stream');
const {CanvasService} = require('./service');
const {createCanvasRouter} = require('../routes/canvas');
const {createArchivePlan, streamArchive} = require('./archive-service');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-archive-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-archive-/);
    fs.rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'upload')});
  const project = service.createProject({name: '直播任务'});
  const file = (relative, content) => {
    const target = service.resolvePath(project.id, relative);
    fs.mkdirSync(path.dirname(target), {recursive: true}); fs.writeFileSync(target, content); return target;
  };
  const a = service.addFile(project.id, {path: file('assets/a.mp4', 'video A'), originalname: 'A.mp4', size: 7});
  const b = service.addFile(project.id, {path: file('assets/b.txt', 'original B'), originalname: 'B.txt', size: 10});
  const result = service.get(project.id);
  for (const asset of result.assets) asset.createdAt = "2026-12-15T12:19:32Z";
  const output = (id, rootId, label, relative, content, extra = {}) => {
    file(relative, content);
    const asset = {id, name: path.basename(relative), type: 'document', format: 'md', collection: false,
      relativePath: relative, size: Buffer.byteLength(content), createdAt: `2026-11-09T00:00:0${id === 'a-old' ? 1 : id === 'a-new' ? 2 : 3}Z`,
      producerNodeId: label, producerNode: {id: label, label, scriptKey: 'llm'}, runId: `run-${id}`,
      lineageVersion: 1, inputAssetIds: [rootId], sourceAssetIds: [rootId], sourceLineage: 'recorded', ...extra};
    result.assets.push(asset); return asset;
  };
  const old = output('a-old', a.id, '观点总结', 'runs/old/summary/output.md', '# 第一版\n');
  const current = output('a-new', a.id, '观点总结', 'runs/new/summary/output.md', '# 第二版\n');
  const other = output('b-new', b.id, '观点总结', 'runs/b/summary/output.md', '# B成果\n');
  const collection = output('parts', a.id, '拆分字幕', 'runs/parts/split/output/part1.srt', '1\n字幕', {name: 'output', format: 'srt', collection: true,
    relativePath: 'runs/parts/split/output'});
  file('runs/parts/split/output/nested/readme.md', '# 集合说明');
  file('runs/parts/split/output/nested/preview.html', '<html><body>preview</body></html>');
  file('runs/parts/split/output/nested/image.png', Buffer.from([137, 80, 78, 71]));
  file('private-settings.json', 'never include me');
  file('runs/unregistered/secret.txt', 'not a registered artifact');
  result.graph = {nodes: ['观点总结', '拆分字幕'].map(id => ({id, kind: 'script', data: {scriptKey: 'llm', label: id}, position: {x: 0, y: 0}})), edges: []};
  result.runtime = {'观点总结': {status: 'completed', outputs: [current, other]}, '拆分字幕': {status: 'completed', outputs: [collection]}};
  service.store.save(result);
  const app = express(); app.use(express.json()); app.use('/api/canvas', createCanvasRouter({service}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  return {root, service, project: result, a, b, old, current, other, collection, file, app,
    base: `http://127.0.0.1:${server.address().port}/api/canvas/projects/${project.id}`};
}
async function unzip(buffer) {
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(buffer, {lazyEntries: true}, (error, value) => error ? reject(error) : resolve(value)));
  return new Promise((resolve, reject) => {
    const files = new Map();
    zip.once('error', reject); zip.once('end', () => resolve(files));
    zip.on('entry', entry => {
      if (entry.fileName.endsWith('/')) {files.set(entry.fileName, null); zip.readEntry(); return;}
      zip.openReadStream(entry, (error, stream) => {
        if (error) {reject(error); return;}
        const chunks = [];stream.on('data', chunk => chunks.push(chunk));stream.once('error', reject);
        stream.once('end', () => {files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry();});
      });
    });
    zip.readEntry();
  });
}

test('shared folder layout makes repeated versions a process subfolder while preserving source isolation', async t => {
  const f = await fixture(t);
  const {buildSourceFolders} = await import('../../shared/artifact-folders.mjs');
  const before = JSON.stringify(f.project);
  const folders = buildSourceFolders(f.project).folders;
  const a = folders.find(folder => folder.source?.id === f.a.id), b = folders.find(folder => folder.source?.id === f.b.id);
  assert.equal(a.versionGroups.length, 1);
  assert.equal(a.versionGroups[0].name, '观点总结');
  assert.deepEqual(a.versionGroups[0].assets.map(asset => asset.id), ['a-new', 'a-old']);
  assert.equal(a.versionGroups[0].latest.id, 'a-new');
  assert.deepEqual(a.versionGroups[0].current.map(asset => asset.id), ['a-new']);
  assert.deepEqual(a.singleAssets.map(asset => asset.id).sort(), [f.a.id, 'parts'].sort());
  assert.equal(b.versionGroups.length, 0, 'same process label from another source cannot become a version');
  assert.equal(JSON.stringify(f.project), before);
});

test('project ZIP streams the displayed source/version tree, original bytes and recursive collections only', async t => {
  const f = await fixture(t);
  const response = await fetch(`${f.base}/archive.zip`);
  assert.equal(response.status, 200);assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.ok(decodeURIComponent(response.headers.get('content-disposition')).includes('直播任务.zip'));
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), 'ZIP64 end record must exist');
  const files = await unzip(bytes);
  assert.equal(files.get('直播任务/20261215_2019_A.mp4/A.mp4').toString(), 'video A');
  assert.equal(files.get('直播任务/20261215_2019_A.mp4/观点总结/A_观点总结_v1.md').toString(), '# 第一版\n');
  assert.equal(files.get('直播任务/20261215_2019_A.mp4/观点总结/A_观点总结_v2.md').toString(), '# 第二版\n');
  assert.equal(files.get('直播任务/20261215_2019_B.txt/B_观点总结_v1.md').toString(), '# B成果\n');
  assert.equal(files.get('直播任务/20261215_2019_A.mp4/A_拆分字幕_v1/nested/readme.md').toString(), '# 集合说明');
  assert.equal(files.get('直播任务/20261215_2019_A.mp4/A_拆分字幕_v1/part1.srt').toString(), '1\n字幕');
  assert.ok(![...files.keys()].some(name => /private-settings|secret\.txt|\.\.\//.test(name)));
  assert.equal(f.service.get(f.project.id).assets.find(asset => asset.id === 'a-old').name, 'output.md', 'archive must not migrate source records');
});

test('source, version and individual collection downloads use the same scoped layout', async t => {
  const f = await fixture(t);
  const {buildSourceFolders} = await import('../../shared/artifact-folders.mjs');
  const folder = buildSourceFolders(f.project).folders.find(item => item.source?.id === f.a.id);
  const folderFiles = await unzip(Buffer.from(await (await fetch(`${f.base}/archive.zip?${new URLSearchParams({folderId: folder.id})}`)).arrayBuffer()));
  assert.ok([...folderFiles.keys()].every(name => !name.includes('/B.txt/')));
  const group = folder.versionGroups[0];
  const response = await fetch(`${f.base}/archive.zip?${new URLSearchParams({folderId: folder.id, versionGroupId: group.id})}`);
  assert.equal(response.status, 200);
  const versionFiles = await unzip(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual([...versionFiles.entries()].filter(([, content]) => content !== null).map(([name]) => name).sort(),
    ['直播任务/20261215_2019_A.mp4/观点总结/A_观点总结_v1.md', '直播任务/20261215_2019_A.mp4/观点总结/A_观点总结_v2.md']);
  const collection = await fetch(`${f.base}/assets/parts/archive.zip`);
  assert.equal(collection.status, 200);
  const collectionEntries = await unzip(Buffer.from(await collection.arrayBuffer()));
  assert.ok(collectionEntries.has('直播任务/A_拆分字幕_v1/nested/readme.md'));
  assert.equal([...collectionEntries.values()].filter(value => value !== null).length, 4);
});

test('collection preview returns recursive safe members, HTML CSP, Range bytes and nested text', async t => {
  const f = await fixture(t);
  const base = `${f.base}/assets/parts`;
  const list = await (await fetch(`${base}/content`)).json();
  assert.deepEqual(list.files.map(file => file.name), ['nested/image.png', 'nested/preview.html', 'nested/readme.md', 'part1.srt']);
  const html = await fetch(`${base}/content?file=nested%2Fpreview.html`);
  assert.equal(html.status, 200);assert.match(html.headers.get('content-security-policy'), /sandbox; default-src 'none'/);
  assert.match(await html.text(), /preview/);
  const range = await fetch(`${base}/content?file=nested%2Fimage.png`, {headers: {Range: 'bytes=1-2'}});
  assert.equal(range.status, 206);assert.deepEqual(Buffer.from(await range.arrayBuffer()), Buffer.from([80, 78]));
  const text = await fetch(`${base}/text?file=nested%2Freadme.md`);
  assert.equal(text.status, 200);assert.deepEqual(await text.json(), {content: '# 集合说明'});
  for (const name of ['../part1.srt', '/etc/passwd', 'nested\\readme.md', 'nested/../readme.md']) {
    const denied = await fetch(`${base}/content?${new URLSearchParams({file: name})}`);
    assert.equal(denied.status, 400);
  }
});

test('invalid scope, missing files and stored path escapes fail before ZIP headers', async t => {
  const f = await fixture(t);
  for (const query of ['folderId=unknown', 'folderId=source%3Aunknown', 'versionGroupId=unknown', 'folderId=a&folderId=b', 'url=https://example.com']) {
    const response = await fetch(`${f.base}/archive.zip?${query}`);
    assert.ok([400, 404].includes(response.status));assert.match(response.headers.get('content-type'), /application\/json/);
  }
  let project = f.service.get(f.project.id);
  project.assets.find(asset => asset.id === 'a-old').relativePath = '../private.txt';f.service.store.save(project);
  let response = await fetch(`${f.base}/archive.zip`);
  assert.equal(response.status, 400);assert.match(response.headers.get('content-type'), /application\/json/);
  project = f.service.get(f.project.id);project.assets.find(asset => asset.id === 'a-old').relativePath = 'missing.md';f.service.store.save(project);
  response = await fetch(`${f.base}/archive.zip`);
  assert.equal(response.status, 404);assert.match(response.headers.get('content-type'), /application\/json/);
});

test('symbolic links in collection previews and archives cannot expose external files', async t => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'external');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside, 'private.txt'), 'private');
  const link = f.service.resolvePath(f.project.id, 'runs/parts/split/output/link');
  try {fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');}
  catch (error) {if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {t.skip('symlinks unavailable');return;} throw error;}
  for (const endpoint of ['/assets/parts/content', '/assets/parts/content?file=link%2Fprivate.txt', '/archive.zip']) {
    const response = await fetch(f.base + endpoint);assert.equal(response.status, 400);assert.match(response.headers.get('content-type'), /application\/json/);
  }
  assert.equal(fs.readFileSync(path.join(outside, 'private.txt'), 'utf8'), 'private');
});

test('web links are exported as shortcuts and duplicate unsafe source names remain bounded within the ZIP', async t => {
  const f = await fixture(t);
  const project = f.service.get(f.project.id);
  project.assets.push({id: 'web', name: '../CON/财经', type: 'webpage', format: 'url', url: 'https://example.com/report', collection: false});
  project.assets.find(asset => asset.id === f.a.id).name = '../CON/财经';
  f.service.store.save(project);
  const files = await unzip(Buffer.from(await (await fetch(`${f.base}/archive.zip`)).arrayBuffer()));
  const shortcuts = [...files.entries()].filter(([name]) => name.endsWith('.url'));
  assert.equal(shortcuts.length, 1);assert.match(shortcuts[0][1].toString(), /URL=https:\/\/example\.com\/report/);
  for (const name of files.keys()) assert.ok(!name.startsWith('/') && !name.split('/').some(part => part === '..'));
});

test('a file changed after planning cannot silently become a successful ZIP', async t => {
  const f = await fixture(t);
  f.app.get('/changed', async (req, res, next) => {
    const plan = await createArchivePlan(f.service, f.project.id, {assetId: f.a.id});
    fs.appendFileSync(f.service.resolvePath(f.project.id, f.a.relativePath), 'changed');
    streamArchive(plan, req, res, next);
  });
  f.app.use((error, req, res, next) => {if (res.headersSent) res.destroy(error);else res.status(error.status || 500).json({error: error.message});});
  const serverOrigin = new URL(f.base).origin;
  let success = false;
  try {
    const response = await fetch(`${serverOrigin}/changed`);
    if (response.status === 200) {await response.arrayBuffer();success = true;}
    else assert.equal(response.status, 409);
  } catch (error) {assert.match(error.message, /terminated|fetch failed|aborted/i);}
  assert.equal(success, false);
  assert.equal((await fetch(`${f.base}/archive.zip?folderId=unknown`)).status, 404, 'a failed response cannot damage the server');
});

test('HEAD validates scope and returns ZIP headers without creating or reading an archive', async t => {
  const f = await fixture(t);
  const response = await fetch(`${f.base}/archive.zip`, {method: 'HEAD'});
  assert.equal(response.status, 200);assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.equal((await response.arrayBuffer()).byteLength, 0);
  let created = false;
  const headers = new Map();let ended = false;
  streamArchive({name: 'test.zip', entries: [{path: 'never-open-me'}]}, {method: 'HEAD'},
    {setHeader: (key, value) => headers.set(key, value), end: () => {ended = true;}}, error => {throw error;},
    {archiveFactory() {created = true;throw new Error('must not create archive');}});
  assert.equal(created, false);assert.equal(ended, true);
  const invalid = await fetch(`${f.base}/archive.zip?folderId=unknown`, {method: 'HEAD'});
  assert.equal(invalid.status, 404);
});

test('an archive error before its first byte goes through the HTTP error handler with usable JSON', async t => {
  const f = await fixture(t);
  f.app.get('/archive-start-failure', (req, res, next) => {
    const fake = new PassThrough();fake.abort = () => fake.destroy();fake.append = () => fake;
    fake.finalize = () => Promise.resolve().then(() => fake.emit('error', Object.assign(new Error('changed file'), {status: 409})));
    streamArchive({name: 'failure.zip', entries: []}, req, res, next, {archiveFactory: () => fake});
  });
  f.app.use((error, req, res, next) => {if (res.headersSent) res.destroy(error);else res.status(error.status || 500).json({error: error.message});});
  const response = await fetch(`${new URL(f.base).origin}/archive-start-failure`);
  assert.equal(response.status, 409);assert.match(response.headers.get('content-type'), /application\/json/);
  assert.equal(response.headers.get('content-disposition'), null);assert.deepEqual(await response.json(), {error: 'changed file'});
  assert.equal((await fetch(`${f.base}/archive.zip?folderId=unknown`)).status, 404);
});

test('client cancellation stops only that stream and running-project downloads exclude unfinished work', async t => {
  const f = await fixture(t);
  const large = f.file('assets/large.mp4', '');fs.truncateSync(large, 32 * 1024 * 1024);
  const live = f.service.get(f.project.id);
  live.assets.find(asset => asset.id === f.a.id).relativePath = 'assets/large.mp4';
  live.run = {id: 'running-archive', status: 'running', logs: []};
  f.service.active.set(f.project.id, {project: live, cancelRequested: false});
  f.file('runs/in-progress/unregistered.mp3', 'not completed');
  const controller = new AbortController();
  const response = await fetch(`${f.base}/archive.zip?${new URLSearchParams({folderId: `source:${f.a.id}`})}`, {signal: controller.signal});
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  controller.abort();await reader.cancel().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 50));
  const next = await fetch(`${f.base}/archive.zip?${new URLSearchParams({folderId: `source:${f.b.id}`})}`);
  assert.equal(next.status, 200);
  const files = await unzip(Buffer.from(await next.arrayBuffer()));
  assert.ok(files.has('直播任务/20261215_2019_B.txt/B_观点总结_v1.md'));
  assert.ok(![...files.keys()].some(name => name.includes('unregistered')));
  assert.equal(f.service.active.get(f.project.id).cancelRequested, false);
  assert.equal(f.service.get(f.project.id).run.status, 'running');
  f.service.active.delete(f.project.id);
});
