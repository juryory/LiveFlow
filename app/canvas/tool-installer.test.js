const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const {Readable, PassThrough} = require('stream');
const {ToolInstaller, extractZip, safeRelative, verifyExecutable} = require('./tool-installer');

const bytes = Buffer.from('MZfixture executable data for installer tests');
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const value of buffer) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
// Deliberately preserve entry names and Unix modes to exercise malicious ZIPs.
function zip(entries) {
  let offset = 0;
  const local = [], central = [];
  for (const entry of entries) {
    const name = Buffer.from(entry.name), body = entry.body || Buffer.alloc(0);
    const checksum = crc32(body), size = entry.size ?? body.length;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(entry.flags || 0, 6);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(body.length, 18); header.writeUInt32LE(size, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, body);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(0x031e, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(entry.flags || 0, 8); directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(body.length, 20); directory.writeUInt32LE(size, 24); directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(((entry.mode || (entry.name.endsWith('/') ? 0x41ed : 0x81a4)) * 65536) >>> 0, 38);
    directory.writeUInt32LE(offset, 42); central.push(directory, name);
    offset += header.length + name.length + body.length;
  }
  const records = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(records.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, records, end]);
}
function response(body, headers = {}) {
  const stream = Readable.from([body.subarray(0, 3), body.subarray(3)]);
  stream.statusCode = 200; stream.headers = {'content-length': String(body.length), 'content-type': 'application/octet-stream', ...headers};
  return stream;
}
function fixture(t, {format = 'gzip', body, source: sourcePatch = {}, ...options} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-tool-installer-'));
  t.after(() => {
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(directory).startsWith('liveflow-tool-installer-'));
    fs.rmSync(directory, {recursive: true, force: true});
  });
  const archive = body || (format === 'gzip' ? zlib.gzipSync(bytes) : format === 'zip' ? zip([{name: 'bin/fixture.exe', body: bytes}]) : bytes);
  const source = {id: 'domestic', label: '国内测试镜像', version: '1.0.0', platforms: ['win32-x64'],
    url: 'https://registry.npmmirror.com/-/binary/fixture/tool', format,
    executable: format === 'zip' ? 'bin/fixture.exe' : 'fixture.exe', expectedBytes: archive.length, sha256: sha256(archive),
    allowedHosts: ['registry.npmmirror.com', 'cdn.npmmirror.com'], verifyArgs: ['-version'], verifyPattern: 'fixture', ...sourcePatch};
  const tools = [{id: 'ffmpeg', name: 'Fixture tool', settingKey: 'FFMPEG_PATH', platforms: ['win32-x64'], sources: [source]}];
  const settings = {FFMPEG_PATH: 'C:\\existing-tools\\ffmpeg.exe'}, saves = [], opened = [], verified = [];
  const manager = new ToolInstaller({rootDir: path.join(directory, 'tools'), tools, platform: 'win32', arch: 'x64',
    getSetting: key => settings[key], saveSettings: patch => {saves.push(patch); Object.assign(settings, patch);},
    openResponse: async url => {opened.push(url.href); return response(archive);},
    verify: async (file, artifact) => {assert.deepEqual(fs.readFileSync(file), bytes); verified.push({file, artifact}); return 'fixture tool 1.0';}, ...options});
  const job = () => manager.snapshot().tools[0].job;
  const settle = async () => {await manager.jobs.get('ffmpeg').promise; return job();};
  return {directory, rootDir: manager.rootDir, manager, archive, source, tools, settings, saves, opened, verified, job, settle};
}
function incoming(f, bodies) {
  const uploadRoot = path.join(f.rootDir, '.incoming', crypto.randomUUID());
  fs.mkdirSync(uploadRoot, {recursive: true});
  const files = bodies.map((body, index) => {
    const file = path.join(uploadRoot, `upload-${index}`); fs.writeFileSync(file, body);
    return {path: file, originalname: 'untrusted-filename.exe', size: body.length};
  });
  return {uploadRoot, files};
}
function official(f, patch = {}) {
  const source = {...f.source, id: 'official', label: '官方备用源', sourceType: 'official',
    url: 'https://github.com/example/tool/releases/download/v1.0/tool.gz', allowedHosts: ['github.com', 'release-assets.githubusercontent.com'], ...patch};
  f.tools[0].sources.push(source); return source;
}

test('gzip installation verifies real extracted bytes, saves only the tool path, and is discoverable after restart', async t => {
  const f = fixture(t);
  const queued = f.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal(queued.status, 'queued');
  const job = await f.settle();
  assert.equal(job.status, 'completed'); assert.equal(job.percent, 100);
  assert.equal(job.downloadedBytes, f.archive.length); assert.equal(job.totalBytes, f.archive.length);
  assert.equal(f.verified.length, 1); assert.equal(f.saves.length, 1);
  assert.deepEqual(Object.keys(f.saves[0]), ['FFMPEG_PATH']);
  assert.equal(f.settings.FFMPEG_PATH, job.path);
  assert.deepEqual(fs.readFileSync(job.path), bytes);
  assert.deepEqual(fs.readdirSync(path.join(f.rootDir, '.staging')), []);
  const restarted = new ToolInstaller({rootDir: f.rootDir, tools: f.tools, platform: 'win32', arch: 'x64', getSetting: key => f.settings[key]});
  assert.equal(restarted.snapshot().tools[0].installed.path, job.path);
  assert.equal(restarted.snapshot().tools[0].job, null);
  assert.ok(!JSON.stringify(restarted.snapshot()).includes('secret'));
  f.manager.start('ffmpeg', {sourceId: 'domestic'}); await f.settle();
  assert.equal(f.opened.length, 1, 'an installed version is verified and reused without a second download');
});

test('multi-component packages deploy FFmpeg and ffprobe together and report aggregate download bytes', async t => {
  const first = zlib.gzipSync(bytes), second = zlib.gzipSync(Buffer.concat([bytes, Buffer.from(' probe')]));
  const f = fixture(t, {source: {artifacts: [
    {url: 'https://registry.npmmirror.com/ffmpeg.gz', executable: 'ffmpeg.exe', expectedBytes: first.length, sha256: sha256(first)},
    {url: 'https://registry.npmmirror.com/ffprobe.gz', executable: 'ffprobe.exe', expectedBytes: second.length, sha256: sha256(second), verifyPattern: 'ffprobe'}
  ]}});
  f.manager.open = async url => response(url.pathname.includes('ffprobe') ? second : first);
  f.manager.verify = async file => {assert.ok(fs.readFileSync(file).subarray(0, 2).equals(Buffer.from('MZ'))); return 'fixture';};
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  const job = await f.settle();
  assert.equal(job.status, 'completed'); assert.equal(job.downloadedBytes, first.length + second.length);
  assert.equal(job.totalBytes, first.length + second.length);
  assert.ok(fs.existsSync(path.join(path.dirname(job.path), 'ffprobe.exe')));
  assert.ok(job.path.endsWith('ffmpeg.exe'));
});

test('ZIP installation preserves the package directory, nested resources and legitimate empty files', async t => {
  const archive = zip([{name: 'bin/', body: Buffer.alloc(0)}, {name: 'bin/fixture.exe', body: bytes}, {name: 'bin/empty.txt'}, {name: 'bin/assets/file.txt', body: Buffer.from('resource')}]);
  const f = fixture(t, {format: 'zip', body: archive});
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  const job = await f.settle();
  assert.equal(job.status, 'completed');
  assert.equal(fs.statSync(path.join(path.dirname(job.path), 'empty.txt')).size, 0);
  assert.equal(fs.readFileSync(path.join(path.dirname(job.path), 'assets', 'file.txt'), 'utf8'), 'resource');
});

test('archive traversal, NTFS paths, symlinks, encrypted entries and duplicate paths cannot deploy or change settings', async t => {
  const attacks = [
    [{name: '../outside.exe', body: bytes}], [{name: '/absolute.exe', body: bytes}], [{name: 'C:/outside.exe', body: bytes}],
    [{name: 'bin\\fixture.exe', body: bytes}], [{name: 'bin/fixture.exe:stream', body: bytes}],
    [{name: 'bin/fixture.exe', body: bytes, mode: 0xa1ff}], [{name: 'bin/fixture.exe', body: bytes, flags: 1}],
    [{name: 'bin/fixture.exe', body: bytes}, {name: 'BIN/FIXTURE.EXE', body: bytes}]
  ];
  for (const [index, entries] of attacks.entries()) await t.test(String(index), async child => {
    const f = fixture(child, {format: 'zip', body: zip(entries)}), original = f.settings.FFMPEG_PATH;
    f.manager.start('ffmpeg', {sourceId: 'domestic'});
    assert.equal((await f.settle()).status, 'failed');
    assert.equal(f.settings.FFMPEG_PATH, original); assert.equal(f.saves.length, 0);
    assert.ok(!fs.existsSync(path.join(f.rootDir, 'ffmpeg', '1.0.0')));
    assert.ok(!fs.existsSync(path.join(f.rootDir, 'outside.exe')));
  });
});

test('download and extraction size limits reject oversized packages before activation', async t => {
  for (const variant of ['download', 'extract']) await t.test(variant, async child => {
    const f = fixture(child, {source: variant === 'download' ? {maxDownloadBytes: 1} : {maxExtractedBytes: 3}});
    f.manager.start('ffmpeg', {sourceId: 'domestic'});
    assert.equal((await f.settle()).status, 'failed'); assert.equal(f.saves.length, 0);
  });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-tool-zip-limit-'));
  t.after(() => {assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(directory, {recursive: true, force: true});});
  const archive = path.join(directory, 'bomb.zip'), output = path.join(directory, 'out'); fs.mkdirSync(output);
  fs.writeFileSync(archive, zip([{name: 'large.bin', body: Buffer.alloc(128)}]));
  await assert.rejects(extractZip(archive, output, {maxBytes: 100}), /超过大小限制/);
});

test('checksum mismatches, non-executable payloads and failed probes keep the old path and remove staging files', async t => {
  for (const variant of ['hash', 'payload', 'probe']) await t.test(variant, async child => {
    const f = fixture(child, variant === 'hash' ? {source: {sha256: '0'.repeat(64)}} : variant === 'payload' ? {body: zlib.gzipSync(Buffer.from('not-an-executable'))} : {});
    if (variant === 'probe') f.manager.verify = async () => {throw new Error('fixture probe failure');};
    f.manager.start('ffmpeg', {sourceId: 'domestic'});
    assert.equal((await f.settle()).status, 'failed'); assert.equal(f.saves.length, 0);
    assert.equal(f.settings.FFMPEG_PATH, 'C:\\existing-tools\\ffmpeg.exe');
    assert.deepEqual(fs.readdirSync(path.join(f.rootDir, '.staging')), []);
  });
});

test('a path save failure rolls back the new version and leaves the previously installed version usable', async t => {
  const f = fixture(t);
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  const first = await f.settle();
  f.source.version = '2.0.0';
  f.manager.saveSettings = () => {throw new Error('fixture settings disk failure');};
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal((await f.settle()).status, 'failed');
  assert.equal(f.settings.FFMPEG_PATH, first.path); assert.ok(fs.existsSync(first.path));
  assert.ok(!fs.existsSync(path.join(f.rootDir, 'ffmpeg', '2.0.0')));
});

test('cancellation closes an in-progress stream, retains configuration and allows a later retry', async t => {
  const f = fixture(t), streaming = new PassThrough();
  streaming.statusCode = 200; streaming.headers = {'content-type': 'application/octet-stream', 'content-length': String(f.archive.length)};
  f.manager.open = async () => {setImmediate(() => streaming.write(f.archive.subarray(0, 5))); return streaming;};
  const started = f.manager.start('ffmpeg', {sourceId: 'domestic'});
  for (let attempt = 0; attempt < 100 && !f.job().downloadedBytes; attempt += 1) await delay(3);
  assert.ok(f.job().downloadedBytes > 0);
  assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'domestic'}), error => error.status === 409);
  assert.throws(() => f.manager.cancel('ffmpeg', 'wrong-job'), error => error.status === 404);
  f.manager.cancel('ffmpeg', started.id);
  assert.equal((await f.settle()).status, 'cancelled'); assert.ok(streaming.destroyed);
  assert.equal(f.saves.length, 0); assert.equal(f.settings.FFMPEG_PATH, 'C:\\existing-tools\\ffmpeg.exe');
  f.manager.open = async () => response(f.archive);
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal((await f.settle()).status, 'completed');
});

test('only registered tool/source IDs on the current platform may start a download', t => {
  const f = fixture(t);
  assert.throws(() => f.manager.start('../outside', {sourceId: 'domestic'}), error => error.status === 404);
  assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'unknown'}), error => error.status === 400);
  f.manager.platform = 'linux';
  assert.equal(f.manager.snapshot().tools[0].supported, false);
  assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'domestic'}), error => error.status === 400);
  assert.equal(f.opened.length, 0);
  for (const value of ['../tool.exe', '/tool.exe', 'C:/tool.exe', 'bin/tool.exe:ads', 'CON/file', 'bin./file', 'file\\name']) assert.throws(() => safeRelative(value));
});

test('non-HTTPS URLs, unlisted hosts and unsafe redirect destinations never receive package downloads', async t => {
  for (const url of ['http://registry.npmmirror.com/tool', 'https://example.invalid/tool', 'https://user:pass@registry.npmmirror.com/tool', 'https://registry.npmmirror.com:8443/tool']) await t.test(url.replace(/\W/g, '-'), child => {
    const f = fixture(child, {source: {url}});
    assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'domestic'}), /不在允许/); assert.equal(f.opened.length, 0);
  });
  const f = fixture(t);
  let opens = 0;
  f.manager.open = async () => {opens += 1; const redirect = response(Buffer.alloc(0)); redirect.statusCode = 302; redirect.headers = {location: 'https://127.0.0.1/private'}; return redirect;};
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal((await f.settle()).status, 'failed'); assert.equal(opens, 1); assert.equal(f.saves.length, 0);
});

test('allowed CDN redirects retain byte and checksum validation', async t => {
  const f = fixture(t), urls = [];
  f.manager.open = async url => {
    urls.push(url.href);
    if (urls.length === 1) {const redirect = response(Buffer.alloc(0)); redirect.statusCode = 302; redirect.headers = {location: 'https://cdn.npmmirror.com/fixture.gz'}; return redirect;}
    return response(f.archive);
  };
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal((await f.settle()).status, 'completed'); assert.equal(urls.length, 2);
});

test('symbolic managed roots are rejected before writing or downloading', t => {
  const f = fixture(t), external = path.join(f.directory, 'external'); fs.mkdirSync(external);
  fs.symlinkSync(external, f.rootDir, 'junction');
  assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'domestic'}), /符号链接/);
  assert.deepEqual(fs.readdirSync(external), []); assert.equal(f.opened.length, 0);
});

test('Chrome verification stays headless and cancellation closes an in-flight browser probe', async t => {
  const controller = new AbortController();
  let launched, started, rejectVersion, closed = 0;
  const versionStarted = new Promise(resolve => {started = resolve;});
  t.mock.method(require('puppeteer-core'), 'launch', async options => {
    launched = options;
    return {
      version: () => {started(); return new Promise((resolve, reject) => {rejectVersion = reject;});},
      close: async () => {closed += 1; rejectVersion?.(new Error('fixture browser closed'));}
    };
  });
  const result = verifyExecutable('C:\\fixture\\chrome.exe', {verifyKind: 'chrome', verifyPattern: 'Chrome'}, controller.signal);
  await versionStarted;
  controller.abort();
  await assert.rejects(result, /fixture browser closed/);
  assert.equal(launched.headless, true); assert.equal(launched.protocolTimeout, 20000);
  assert.ok(launched.args.includes('--no-first-run')); assert.ok(closed >= 1);
});

test('temporary Windows package locks are retried before committing the verified tool', async t => {
  const f = fixture(t);
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from.endsWith(`${path.sep}unpacked`) && ++attempts <= 2) throw Object.assign(new Error('fixture package is temporarily locked'), {code: attempts === 1 ? 'EPERM' : 'EBUSY'});
    return rename(from, to);
  });
  f.manager.start('ffmpeg', {sourceId: 'domestic'});
  const job = await f.settle();
  assert.equal(job.status, 'completed'); assert.equal(attempts, 3);
  assert.equal(f.settings.FFMPEG_PATH, job.path); assert.deepEqual(fs.readFileSync(job.path), bytes);
});

test('cancellation interrupts package-lock backoff and leaves the original configured version unchanged', async t => {
  const f = fixture(t);
  let attempts = 0;
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from.endsWith(`${path.sep}unpacked`)) {attempts += 1; throw Object.assign(new Error('fixture package lock'), {code: 'EACCES'});}
    return rename(from, to);
  });
  const job = f.manager.start('ffmpeg', {sourceId: 'domestic'});
  for (let attempt = 0; attempt < 100 && !attempts; attempt += 1) await delay(3);
  assert.ok(attempts > 0);
  f.manager.cancel('ffmpeg', job.id);
  assert.equal((await f.settle()).status, 'cancelled');
  assert.equal(f.saves.length, 0); assert.equal(f.settings.FFMPEG_PATH, 'C:\\existing-tools\\ffmpeg.exe');
  assert.ok(!fs.existsSync(path.join(f.rootDir, 'ffmpeg', '1.0.0')));
  assert.deepEqual(fs.readdirSync(path.join(f.rootDir, '.staging')), []);
});

test('automatic selection falls back in catalog order and exposes the actual source and attempt history', async t => {
  const f = fixture(t); official(f);
  const opened = [];
  f.manager.open = async url => {
    opened.push(url.hostname);
    if (url.hostname === 'registry.npmmirror.com') throw new Error('fixture mirror is unavailable');
    return response(f.archive);
  };
  assert.equal(f.manager.start('ffmpeg', {sourceId: 'auto'}).sourceId, 'domestic');
  const job = await f.settle();
  assert.equal(job.status, 'completed'); assert.equal(job.sourceId, 'official'); assert.equal(job.sourceLabel, '官方备用源');
  assert.deepEqual(opened, ['registry.npmmirror.com', 'github.com']);
  assert.deepEqual(job.attempts.map(attempt => attempt.status), ['failed', 'completed']);
  assert.match(job.warning, /备用/); assert.equal(f.saves.length, 1);
  assert.deepEqual(fs.readdirSync(path.join(f.rootDir, '.staging')), []);
});

test('automatic selection keeps per-source integrity checks and reports all sources failing without changing configuration', async t => {
  const f = fixture(t); official(f, {sha256: '0'.repeat(64)});
  f.source.sha256 = '1'.repeat(64);
  f.manager.start('ffmpeg', {sourceId: 'auto'});
  const job = await f.settle();
  assert.equal(job.status, 'failed'); assert.equal(job.attempts.length, 2); assert.match(job.error, /所有下载源/);
  assert.ok(job.attempts.every(attempt => /SHA-256/.test(attempt.error)));
  assert.equal(f.saves.length, 0); assert.equal(f.settings.FFMPEG_PATH, 'C:\\existing-tools\\ffmpeg.exe');
  assert.deepEqual(fs.readdirSync(path.join(f.rootDir, '.staging')), []);
  assert.equal(f.manager.active, null);
});

test('an explicitly selected source never falls back, and cancellation of automatic downloads never opens the backup', async t => {
  const explicit = fixture(t); official(explicit);
  explicit.manager.open = async url => {explicit.opened.push(url.href); throw new Error('fixture unavailable');};
  explicit.manager.start('ffmpeg', {sourceId: 'domestic'});
  assert.equal((await explicit.settle()).status, 'failed'); assert.equal(explicit.opened.length, 1);

  const f = fixture(t); official(f); let opens = 0;
  const stream = new PassThrough(); stream.statusCode = 200; stream.headers = {'content-length': String(f.archive.length)};
  f.manager.open = async () => {opens += 1; setImmediate(() => stream.write(f.archive.subarray(0, 3))); return stream;};
  const job = f.manager.start('ffmpeg', {sourceId: 'auto'});
  for (let attempt = 0; attempt < 100 && !f.job().downloadedBytes; attempt += 1) await delay(3);
  f.manager.cancel('ffmpeg', job.id);
  assert.equal((await f.settle()).status, 'cancelled'); assert.equal(opens, 1); assert.equal(f.saves.length, 0);
});

test('mirror and official sources with identical registered package hashes safely reuse one managed version', async t => {
  const f = fixture(t); official(f);
  f.manager.start('ffmpeg', {sourceId: 'domestic'}); const first = await f.settle();
  f.manager.start('ffmpeg', {sourceId: 'official'}); const second = await f.settle();
  assert.equal(second.status, 'completed'); assert.equal(second.path, first.path); assert.equal(f.opened.length, 1);
  assert.equal(f.verified.length, 2);
});

test('MD5-only pinned packages reuse mirror installations across sources and every defined digest must match', async t => {
  const f = fixture(t, {format: 'zip'}); delete f.source.sha256;
  f.source.md5 = crypto.createHash('md5').update(f.archive).digest('base64');
  const source = official(f);
  f.manager.start('ffmpeg', {sourceId: 'domestic'}); const first = await f.settle();
  assert.equal(first.status, 'completed');
  f.manager.start('ffmpeg', {sourceId: 'official'}); const second = await f.settle();
  assert.equal(second.status, 'completed'); assert.equal(second.path, first.path);
  assert.equal(f.opened.length, 1); assert.equal(f.verified.length, 2);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.rootDir, 'ffmpeg', '1.0.0', '.liveflow-tool.json'), 'utf8'));
  assert.equal(receipt.artifacts[0].md5, f.source.md5);
  source.sha256 = sha256(f.archive); source.md5 = Buffer.alloc(16).toString('base64');
  assert.equal(f.manager.installed(f.tools[0], source), null, 'a matching SHA cannot override a different pinned MD5');
  source.md5 = f.source.md5; source.sha256 = '0'.repeat(64);
  assert.equal(f.manager.installed(f.tools[0], source), null, 'a matching MD5 cannot override a different pinned SHA');
});

test('local raw, gzip and ZIP packages use fixed digests, ignore file names and clean uploads on success', async t => {
  for (const format of ['raw', 'gzip', 'zip']) await t.test(format, async child => {
    const f = fixture(child, {format}), upload = incoming(f, [f.archive]);
    const queued = f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
    assert.equal(queued.localImport, true); assert.equal(queued.status, 'queued');
    assert.throws(() => f.manager.start('ffmpeg', {sourceId: 'domestic'}), error => error.status === 409);
    const job = await f.settle();
    assert.equal(job.status, 'completed'); assert.equal(job.downloadedBytes, f.archive.length); assert.equal(job.totalBytes, f.archive.length);
    assert.equal(f.opened.length, 0); assert.equal(f.verified.length, 1); assert.deepEqual(fs.readFileSync(job.path), bytes);
    assert.ok(!fs.existsSync(upload.uploadRoot));
    assert.ok(!JSON.stringify(job).includes(upload.files[0].path));
  });
});

test('local multi-component packages may mix registered compressed and raw representations in any upload order', async t => {
  const probe = Buffer.concat([bytes, Buffer.from(' probe')]), gzProbe = zlib.gzipSync(probe);
  const f = fixture(t, {source: {artifacts: [
    {executable: 'ffmpeg.exe', local: [{format: 'raw', expectedBytes: bytes.length, sha256: sha256(bytes)}]},
    {url: 'https://registry.npmmirror.com/probe.gz', executable: 'ffprobe.exe', expectedBytes: gzProbe.length, sha256: sha256(gzProbe),
      local: [{format: 'raw', expectedBytes: probe.length, sha256: sha256(probe)}]}
  ]}});
  f.manager.verify = async file => {assert.ok(fs.readFileSync(file).subarray(0, 2).equals(Buffer.from('MZ'))); f.verified.push(file);};
  const upload = incoming(f, [probe, f.archive]);
  f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
  const job = await f.settle(); assert.equal(job.status, 'completed'); assert.equal(f.verified.length, 2);
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(job.path), 'ffprobe.exe')), probe);
  assert.ok(!fs.existsSync(upload.uploadRoot)); assert.equal(f.opened.length, 0);
});

test('local source auto selection binds a complete registered version and source.localArtifacts defines a complete alternate component set', async t => {
  const f = fixture(t);
  f.source.sha256 = '0'.repeat(64);
  const source = official(f, {sha256: sha256(f.archive), sourceType: 'official', localFiles: [{name: 'fixture.exe', label: 'Fixture', hint: '固定版本', accept: '.exe'}], importFormats: ['raw'],
    localArtifacts: [{format: 'raw', expectedBytes: bytes.length, sha256: sha256(bytes)}]});
  const snapshot = f.manager.snapshot().tools[0].sources[1];
  assert.equal(snapshot.sourceType, 'official'); assert.deepEqual(snapshot.localFiles, source.localFiles); assert.deepEqual(snapshot.importFormats, ['raw']);
  const upload = incoming(f, [bytes]);
  f.manager.importLocal('ffmpeg', {sourceId: 'auto', ...upload});
  const job = await f.settle(); assert.equal(job.status, 'completed'); assert.equal(job.sourceId, 'official');
  assert.ok(!fs.existsSync(upload.uploadRoot));
});

test('a separately pinned local component set is accepted even when the online transport has no digest', async t => {
  const f = fixture(t); delete f.source.sha256;
  f.source.localArtifacts = [{format: 'raw', expectedBytes: bytes.length, sha256: sha256(bytes)}];
  const upload = incoming(f, [bytes]);
  f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
  assert.equal((await f.settle()).status, 'completed'); assert.equal(f.opened.length, 0); assert.ok(!fs.existsSync(upload.uploadRoot));
});

test('local incomplete, extra, modified, mislabeled-format and oversized packages never execute or save, and clean their uploads', async t => {
  for (const variant of ['incomplete', 'extra', 'hash', 'format', 'oversized']) await t.test(variant, async child => {
    const f = fixture(child);
    let bodies = [f.archive];
    if (variant === 'incomplete') f.source.artifacts = [{executable: 'one.exe'}, {executable: 'two.exe'}];
    if (variant === 'extra') bodies.push(f.archive);
    if (variant === 'hash') bodies = [Buffer.from('MZtotally different package')];
    if (variant === 'format') {bodies = [bytes]; f.source.expectedBytes = bytes.length; f.source.sha256 = sha256(bytes);}
    if (variant === 'oversized') f.source.maxDownloadBytes = 1;
    const upload = incoming(f, bodies);
    f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
    const job = await f.settle(); assert.equal(job.status, 'failed'); assert.equal(f.verified.length, 0); assert.equal(f.saves.length, 0);
    assert.ok(!fs.existsSync(upload.uploadRoot)); assert.equal(f.manager.active, null);
    assert.ok(!fs.existsSync(path.join(f.rootDir, 'ffmpeg', '1.0.0')));
  });
});

test('local packages are fully checked before any executable runs, including registered raw payload header checks', async t => {
  const f = fixture(t, {format: 'raw', body: Buffer.from('not a PE executable')});
  const upload = incoming(f, [f.archive]);
  f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
  assert.equal((await f.settle()).status, 'failed'); assert.equal(f.verified.length, 0); assert.equal(f.saves.length, 0);
  assert.ok(!fs.existsSync(upload.uploadRoot));
  const pair = fixture(t, {format: 'raw', source: {artifacts: [{executable: 'one.exe'}, {executable: 'two.exe', sha256: '0'.repeat(64)}]}});
  const two = incoming(pair, [bytes, bytes]);
  pair.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...two});
  assert.equal((await pair.settle()).status, 'failed'); assert.equal(pair.verified.length, 0); assert.equal(pair.saves.length, 0);
  assert.ok(!fs.existsSync(two.uploadRoot));
});

test('local ZIP imports reuse traversal-safe extraction even if the bad archive has a registered checksum', async t => {
  const f = fixture(t, {format: 'zip', body: zip([{name: '../outside.exe', body: bytes}])});
  const upload = incoming(f, [f.archive]);
  f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload});
  assert.equal((await f.settle()).status, 'failed'); assert.equal(f.verified.length, 0);
  assert.ok(!fs.existsSync(upload.uploadRoot)); assert.ok(!fs.existsSync(path.join(f.rootDir, 'outside.exe')));
});

test('import path validation refuses arbitrary roots, outside files, symlinks and duplicate uploads without removing external files', t => {
  const f = fixture(t), external = path.join(f.directory, 'external'); fs.mkdirSync(external);
  const outside = path.join(external, 'package.exe'); fs.writeFileSync(outside, bytes);
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', uploadRoot: external, files: [{path: outside}]}), /超出管理范围/);
  assert.deepEqual(fs.readFileSync(outside), bytes);
  const outsideUpload = incoming(f, [f.archive]);
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', uploadRoot: outsideUpload.uploadRoot, files: [{path: outside}]}), /超出上传目录/);
  assert.ok(!fs.existsSync(outsideUpload.uploadRoot)); assert.ok(fs.existsSync(outside));
  const duplicate = incoming(f, [f.archive]);
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', uploadRoot: duplicate.uploadRoot, files: [duplicate.files[0], duplicate.files[0]]}), /重复/);
  assert.ok(!fs.existsSync(duplicate.uploadRoot));
  const linkUpload = incoming(f, []), link = path.join(linkUpload.uploadRoot, 'link'); fs.symlinkSync(external, link, 'junction');
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', uploadRoot: linkUpload.uploadRoot, files: [{path: path.join(link, 'package.exe')}]}), /符号链接/);
  assert.ok(!fs.existsSync(linkUpload.uploadRoot)); assert.ok(fs.existsSync(outside));
  const rootLink = path.join(f.rootDir, '.incoming', 'root-link'); fs.symlinkSync(external, rootLink, 'junction');
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', uploadRoot: rootLink, files: [{path: path.join(rootLink, 'package.exe')}]}), /符号链接/);
  assert.ok(fs.existsSync(outside)); assert.equal(f.saves.length, 0);
});

test('imports with no trusted digest or an unsupported source are rejected and remove only their request directories', t => {
  const f = fixture(t); delete f.source.sha256;
  const upload = incoming(f, [f.archive]);
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload}), /可信校验值/);
  assert.ok(!fs.existsSync(upload.uploadRoot));
  const invalid = incoming(f, [f.archive]);
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'unknown', ...invalid}), /安装来源/);
  assert.ok(!fs.existsSync(invalid.uploadRoot)); assert.equal(f.manager.active, null);
});

test('oversized and truncated uploads are refused before hashing and their request directories are cleaned', t => {
  const f = fixture(t), upload = incoming(f, [f.archive]);
  upload.files[0].size += 1;
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...upload}), /上传不完整/);
  assert.ok(!fs.existsSync(upload.uploadRoot));
  const huge = incoming(f, [Buffer.from('MZ')]);
  fs.truncateSync(huge.files[0].path, 1024 * 1024 * 1024 + 1);
  delete huge.files[0].size;
  assert.throws(() => f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...huge}), /超过大小限制/);
  assert.ok(!fs.existsSync(huge.uploadRoot)); assert.equal(f.manager.active, null); assert.equal(f.verified.length, 0);
});

test('local cancellation cleans uploads and staging without fallback, and a local activation failure preserves the prior version', async t => {
  const f = fixture(t); official(f);
  const upload = incoming(f, [f.archive]), job = f.manager.importLocal('ffmpeg', {sourceId: 'auto', ...upload});
  f.manager.cancel('ffmpeg', job.id);
  assert.equal((await f.settle()).status, 'cancelled'); assert.ok(!fs.existsSync(upload.uploadRoot)); assert.equal(f.opened.length, 0);
  assert.equal(f.saves.length, 0);
  f.manager.start('ffmpeg', {sourceId: 'domestic'}); const first = await f.settle();
  f.source.version = '2.0.0';
  f.manager.saveSettings = () => {throw new Error('fixture cannot save settings');};
  const second = incoming(f, [f.archive]);
  f.manager.importLocal('ffmpeg', {sourceId: 'domestic', ...second});
  assert.equal((await f.settle()).status, 'failed'); assert.equal(f.settings.FFMPEG_PATH, first.path); assert.ok(fs.existsSync(first.path));
  assert.ok(!fs.existsSync(path.join(f.rootDir, 'ffmpeg', '2.0.0'))); assert.ok(!fs.existsSync(second.uploadRoot));
});
