const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {createSettingsRouter} = require('./settings-router');
const {settingsStore} = require('../../config/settingsStore');
const auth = require('../../utils/settingsAuth');
const loginThrottle = require('../../utils/loginThrottle');

async function fixture(t, {password = '', startError = null, importError = null} = {}) {
  const previous = settingsStore.getAll();
  const settings = {SETTINGS_ACCESS_PASSWORD: password ? auth.hashSettingsPassword(password) : ''};
  settingsStore.init({getAll: () => settings});
  auth.clearAllSettingsSessions();
  loginThrottle._resetForTests();
  t.after(() => {
    settingsStore.init({getAll: () => previous});
    auth.clearAllSettingsSessions();
    loginThrottle._resetForTests();
  });
  const calls = [];
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-tool-routes-'));
  t.after(() => {
    assert.equal(path.dirname(rootDir), os.tmpdir());
    assert.ok(path.basename(rootDir).startsWith('liveflow-tool-routes-'));
    fs.rmSync(rootDir, {recursive: true, force: true});
  });
  const snapshot = {platform: 'win32-x64', tools: [{id: 'ffmpeg', available: true, supported: true, sources: [{id: 'npmmirror'}]}], jobs: []};
  const manager = {
    rootDir,
    snapshot() {calls.push(['snapshot']); return snapshot;},
    start(toolId, options) {
      calls.push(['start', toolId, options]);
      if (startError) throw startError;
      if (toolId !== 'ffmpeg' || options.sourceId !== 'npmmirror') {
        throw Object.assign(new Error('工具或下载源不存在'), {status: 400});
      }
      return {id: 'fixture-job', toolId, sourceId: options.sourceId, status: 'downloading', loadedBytes: 0};
    },
    importLocal(toolId, options) {
      calls.push(['importLocal', toolId, options]);
      if (importError) throw importError;
      return {id: 'fixture-import', toolId, sourceId: options.sourceId, status: 'validating', loadedBytes: 0};
    },
    cancel(toolId, jobId) {
      calls.push(['cancel', toolId, jobId]);
      return {id: jobId, toolId, status: 'cancelled'};
    }
  };
  const app = express();
  app.use(express.json());
  app.use('/api/canvas/settings', createSettingsRouter({installer: manager}));
  const server = await new Promise(resolve => {const listener = app.listen(0, '127.0.0.1', () => resolve(listener));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/settings`;
  const request = (suffix, {method = 'GET', body, headers = {}} = {}) => fetch(base + suffix, {
    method, headers: {'Content-Type': 'application/json', ...headers},
    ...(body === undefined ? {} : {body: JSON.stringify(body)})
  });
  const upload = (suffix, form, {headers = {}} = {}) => fetch(base + suffix, {method: 'POST', body: form, headers});
  return {calls, snapshot, request, upload, base, manager, rootDir};
}

function packageForm({files = [['ffmpeg-win32-x64.gz', 'ffmpeg-package'], ['ffprobe-win32-x64.gz', 'ffprobe-package']], fields = {}} = {}) {
  const form = new FormData();
  for (const [name, contents] of files) form.append('files', new Blob([contents]), name);
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

function incomingEntries(f) {
  const incoming = path.join(f.rootDir, '.incoming');
  return fs.existsSync(incoming) ? fs.readdirSync(incoming) : [];
}

async function waitFor(predicate, description) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, description);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('tool routes expose status and forward curated-source installation and cancellation', async t => {
  const f = await fixture(t);
  let response = await f.request('/tools');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), f.snapshot);
  response = await f.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}});
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), {job: {id: 'fixture-job', toolId: 'ffmpeg', sourceId: 'npmmirror', status: 'downloading', loadedBytes: 0}});
  response = await f.request('/tools/ffmpeg/cancel', {method: 'POST', body: {jobId: 'fixture-job'}});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {job: {id: 'fixture-job', toolId: 'ffmpeg', status: 'cancelled'}});
  assert.deepEqual(f.calls, [['snapshot'], ['start', 'ffmpeg', {sourceId: 'npmmirror'}], ['cancel', 'ffmpeg', 'fixture-job']]);
});

test('tool install rejects arbitrary URLs and extra request fields before invoking the manager', async t => {
  const f = await fixture(t);
  for (const body of [[], {}, {sourceId: 1}, {url: 'https://example.invalid/tool.exe'},
    {sourceId: 'npmmirror', url: 'https://example.invalid/tool.exe'}, {sourceId: 'npmmirror', path: '../tool.exe'}]) {
    const response = await f.request('/tools/ffmpeg/install', {method: 'POST', body});
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {error: '请选择有效的工具下载源'});
  }
  assert.deepEqual(f.calls, []);
});

test('tool cancellation validates job identifiers and rejects extra fields before manager access', async t => {
  const f = await fixture(t);
  for (const body of [[], {}, {jobId: 2}, {jobId: 'fixture-job', force: true}, {jobId: 'fixture-job', url: 'https://example.invalid/tool.exe'}]) {
    const response = await f.request('/tools/ffmpeg/cancel', {method: 'POST', body});
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {error: '请选择有效的部署任务'});
  }
  assert.deepEqual(f.calls, []);
});

test('tool routes preserve unknown-tool errors and global installation conflicts', async t => {
  const f = await fixture(t);
  for (const [toolId, sourceId] of [['unknown-tool', 'npmmirror'], ['ffmpeg', 'unknown-source']]) {
    const response = await f.request(`/tools/${toolId}/install`, {method: 'POST', body: {sourceId}});
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {error: '工具或下载源不存在'});
  }
  const busy = await fixture(t, {startError: Object.assign(new Error('已有工具正在部署，请等待完成或取消'), {status: 409})});
  const response = await busy.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}});
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {error: '已有工具正在部署，请等待完成或取消'});
});

test('existing settings password protects tool status, installation and cancellation until login', async t => {
  const password = 'tool-route-fixture-password';
  const f = await fixture(t, {password});
  const operations = [
    ['/tools', {}],
    ['/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}}],
    ['/tools/ffmpeg/cancel', {method: 'POST', body: {jobId: 'fixture-job'}}]
  ];
  for (const [path, options] of operations) assert.equal((await f.request(path, options)).status, 401);
  assert.deepEqual(f.calls, []);
  const login = await f.request('/auth/login', {method: 'POST', body: {password}});
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const [path, options] of operations) {
    const response = await f.request(path, {...options, headers: {Cookie: cookie}});
    assert.equal(response.status, path.endsWith('/install') ? 202 : 200);
  }
  assert.deepEqual(f.calls, [['snapshot'], ['start', 'ffmpeg', {sourceId: 'npmmirror'}], ['cancel', 'ffmpeg', 'fixture-job']]);
  const logout = await f.request('/auth/logout', {method: 'POST', body: {}, headers: {Cookie: cookie}});
  assert.equal(logout.status, 200);
  assert.equal((await f.request('/tools', {headers: {Cookie: cookie}})).status, 401);
  assert.equal(f.calls.length, 3);
});

test('tool mutation routes reject cross-origin requests before manager access', async t => {
  const f = await fixture(t);
  for (const [path, body] of [['/tools/ffmpeg/install', {sourceId: 'npmmirror'}], ['/tools/ffmpeg/cancel', {jobId: 'fixture-job'}]]) {
    const response = await f.request(path, {method: 'POST', body, headers: {Origin: 'https://another-site.invalid'}});
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {error: '设置修改只接受同源请求'});
  }
  assert.deepEqual(f.calls, []);
  const accepted = await f.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}, headers: {Origin: new URL(f.base).origin}});
  assert.equal(accepted.status, 202);
  assert.deepEqual(f.calls, [['start', 'ffmpeg', {sourceId: 'npmmirror'}]]);
});

test('local import forwards uploaded package files from an isolated incoming directory', async t => {
  const f = await fixture(t);
  const response = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm({fields: {sourceId: 'npmmirror'}}));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), {job: {id: 'fixture-import', toolId: 'ffmpeg', sourceId: 'npmmirror', status: 'validating', loadedBytes: 0}});
  const imports = f.calls.filter(call => call[0] === 'importLocal');
  assert.equal(imports.length, 1);
  const [, toolId, options] = imports[0];
  assert.equal(toolId, 'ffmpeg');
  assert.equal(options.sourceId, 'npmmirror');
  assert.equal(path.dirname(options.uploadRoot), path.join(f.rootDir, '.incoming'));
  assert.match(path.basename(options.uploadRoot), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.deepEqual(options.files.map(file => ({name: file.originalname, size: file.size, contents: fs.readFileSync(file.path, 'utf8')})), [
    {name: 'ffmpeg-win32-x64.gz', size: 14, contents: 'ffmpeg-package'},
    {name: 'ffprobe-win32-x64.gz', size: 15, contents: 'ffprobe-package'}
  ]);
  for (const file of options.files) assert.equal(path.dirname(file.path), options.uploadRoot);
});

test('local import accepts four packages plus the optional source field and rejects a fifth package', async t => {
  const f = await fixture(t);
  const files = Array.from({length: 4}, (_, index) => [`tool-${index}.exe`, `package-${index}`]);
  const accepted = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm({files, fields: {sourceId: 'npmmirror'}}));
  assert.equal(accepted.status, 202);
  const imports = f.calls.filter(call => call[0] === 'importLocal');
  assert.equal(imports.length, 1);
  assert.equal(imports[0][2].sourceId, 'npmmirror');
  assert.equal(imports[0][2].files.length, 4);
  const retainedDirectories = incomingEntries(f);
  const rejected = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm({files: [...files, ['tool-4.exe', 'package-4']], fields: {sourceId: 'npmmirror'}}));
  assert.equal(rejected.status, 400);
  assert.equal(f.calls.filter(call => call[0] === 'importLocal').length, 1);
  assert.deepEqual(incomingEntries(f), retainedDirectories);
});

test('local import rejects unknown tool, source and unsupported platforms before writing packages', async t => {
  const f = await fixture(t);
  for (const suffix of ['/tools/unknown/import?sourceId=npmmirror', '/tools/ffmpeg/import?sourceId=unknown', '/tools/ffmpeg/import']) {
    const response = await f.upload(suffix, packageForm());
    assert.equal(response.status, 400);
    assert.deepEqual(incomingEntries(f), []);
  }
  f.snapshot.tools[0].supported = false;
  const unsupported = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm());
  assert.equal(unsupported.status, 400);
  assert.deepEqual(incomingEntries(f), []);
  assert.equal(f.calls.some(call => call[0] === 'importLocal'), false);
});

test('local import validates multipart fields and package count and cleans rejected uploads', async t => {
  const f = await fixture(t);
  for (const form of [
    packageForm({files: []}),
    packageForm({fields: {sourceId: 'different-source'}}),
    packageForm({fields: {url: 'https://example.invalid/tool.exe'}}),
    packageForm({fields: {path: '../tool.exe'}}),
    packageForm({files: Array.from({length: 5}, (_, index) => [`tool-${index}.exe`, 'small-package'])})
  ]) {
    const response = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', form);
    assert.equal(response.status, 400);
    assert.deepEqual(incomingEntries(f), []);
  }
  const jsonResponse = await f.request('/tools/ffmpeg/import?sourceId=npmmirror', {method: 'POST', body: {files: ['/tmp/tool.exe']}});
  assert.equal(jsonResponse.status, 400);
  assert.deepEqual(incomingEntries(f), []);
  assert.equal(f.calls.some(call => call[0] === 'importLocal'), false);
});

test('local import respects active installation conflicts without writing packages', async t => {
  const f = await fixture(t);
  f.manager.active = {id: 'active-install'};
  const response = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm());
  assert.equal(response.status, 409);
  assert.deepEqual(incomingEntries(f), []);
  assert.equal(f.calls.some(call => call[0] === 'importLocal'), false);
});

test('local import cleans incoming files when the installation manager rejects the package', async t => {
  const f = await fixture(t, {importError: Object.assign(new Error('fixture invalid package'), {status: 400})});
  const response = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm());
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {error: 'fixture invalid package'});
  assert.deepEqual(incomingEntries(f), []);
  assert.equal(f.calls.filter(call => call[0] === 'importLocal').length, 1);
});

test('a truncated multipart body cleans its temporary package and releases the upload reservation', async t => {
  const f = await fixture(t);
  const boundary = 'liveflow-truncated-boundary';
  const response = await fetch(f.base + '/tools/ffmpeg/import?sourceId=npmmirror', {
    method: 'POST', headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`},
    body: `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="tool.exe"\r\nContent-Type: application/octet-stream\r\n\r\nincomplete`
  });
  assert.equal(response.status, 400);
  assert.deepEqual(incomingEntries(f), []);
  assert.equal(f.calls.some(call => call[0] === 'importLocal'), false);
  const retry = await f.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}});
  assert.equal(retry.status, 202);
});

test('an unfinished upload blocks concurrent install and import, then cleans up and unlocks on abort', async t => {
  const f = await fixture(t);
  const boundary = 'liveflow-route-test-boundary';
  const pending = http.request(f.base + '/tools/ffmpeg/import?sourceId=npmmirror', {
    method: 'POST', headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`}
  });
  pending.on('error', () => {});
  t.after(() => pending.destroy());
  pending.write(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="ffmpeg-win32-x64.gz"\r\nContent-Type: application/octet-stream\r\n\r\nincomplete`);
  await waitFor(() => incomingEntries(f).length > 0, 'the incoming upload should reserve a temporary directory');
  const install = await f.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}});
  assert.equal(install.status, 409);
  const upload = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm());
  assert.equal(upload.status, 409);
  assert.equal(f.calls.some(call => ['start', 'importLocal'].includes(call[0])), false);
  pending.destroy();
  await waitFor(() => incomingEntries(f).length === 0, 'aborting an upload should remove its incoming directory');
  const retry = await f.request('/tools/ffmpeg/install', {method: 'POST', body: {sourceId: 'npmmirror'}});
  assert.equal(retry.status, 202);
});

test('local import enforces settings authentication and same-origin checks before writing packages', async t => {
  const f = await fixture(t, {password: 'local-import-route-password'});
  const unauthenticated = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm());
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(incomingEntries(f), []);
  const login = await f.request('/auth/login', {method: 'POST', body: {password: 'local-import-route-password'}});
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const crossOrigin = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm(), {headers: {Cookie: cookie, Origin: 'https://another-site.invalid'}});
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(incomingEntries(f), []);
  const accepted = await f.upload('/tools/ffmpeg/import?sourceId=npmmirror', packageForm(), {headers: {Cookie: cookie, Origin: new URL(f.base).origin}});
  assert.equal(accepted.status, 202);
  assert.equal(f.calls.filter(call => call[0] === 'importLocal').length, 1);
});
