const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {requireCosConfiguration} = require('../../utils/cosConfiguration');

const keys = ['COS_BUCKET', 'COS_REGION', 'TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY'];
const configured = () => ({cos: {bucket: 'fixture-bucket', region: 'fixture-region'}, tencent: {secretId: 'fixture-id', secretKey: 'fixture-key'}});

test('COS configuration aggregates all missing keys in configuration order', () => {
  assert.throws(() => requireCosConfiguration({}), error => {
    assert.equal(error.status, 400);
    assert.equal(error.code, 'COS_CONFIGURATION_MISSING');
    assert.deepEqual(error.missingKeys, keys);
    assert.ok(keys.every(key => error.message.includes(key)));
    assert.match(error.message, /config\/\.env/);
    assert.match(error.message, /原版 LiveFlow 设置页/);
    return true;
  });
});

test('COS configuration treats whitespace-only values as missing', () => {
  assert.throws(() => requireCosConfiguration({cos: {bucket: '  ', region: '\n\t'}, tencent: {secretId: '\r\n', secretKey: '\t '}}), error => {
    assert.deepEqual(error.missingKeys, keys);
    return true;
  });
});

test('COS configuration rejects values that are not strings', () => {
  assert.throws(() => requireCosConfiguration({cos: {bucket: 123, region: false}, tencent: {secretId: ['id'], secretKey: {value: 'key'}}}), error => {
    assert.deepEqual(error.missingKeys, keys);
    return true;
  });
});

test('COS configuration returns a trimmed snapshot without mutating supplied settings', () => {
  const configuration = Object.freeze({
    cos: Object.freeze({bucket: ' fixture-bucket \n', region: '\tfixture-region '}),
    tencent: Object.freeze({secretId: ' fixture-id ', secretKey: '\nfixture-key\t'})
  });
  const snapshot = requireCosConfiguration(configuration);
  assert.deepEqual(snapshot, {bucket: 'fixture-bucket', region: 'fixture-region', secretId: 'fixture-id', secretKey: 'fixture-key'});
  assert.equal(configuration.cos.bucket, ' fixture-bucket \n');
  assert.equal(configuration.tencent.secretKey, '\nfixture-key\t');
  snapshot.bucket = 'different';
  assert.equal(configuration.cos.bucket, ' fixture-bucket \n');
});

test('COS configuration reads each configuration section once for a consistent snapshot', () => {
  let cosReads = 0, tencentReads = 0;
  const fixture = configured();
  const configuration = {
    get cos() { cosReads += 1; return fixture.cos; },
    get tencent() { tencentReads += 1; return fixture.tencent; }
  };
  assert.deepEqual(requireCosConfiguration(configuration), {bucket: 'fixture-bucket', region: 'fixture-region', secretId: 'fixture-id', secretKey: 'fixture-key'});
  assert.equal(cosReads, 1);
  assert.equal(tencentReads, 1);
});

test('COS configuration errors expose missing key names without credential values', () => {
  const configuration = configured();
  configuration.cos.bucket = '';
  configuration.tencent.secretId = 'sensitive-test-identifier';
  configuration.tencent.secretKey = 'sensitive-test-secret';
  assert.throws(() => requireCosConfiguration(configuration), error => {
    assert.deepEqual(error.missingKeys, ['COS_BUCKET']);
    for (const value of [configuration.tencent.secretId, configuration.tencent.secretKey, configuration.cos.region]) {
      assert.ok(!error.message.includes(value));
      assert.ok(!JSON.stringify(error).includes(value));
    }
    return true;
  });
});

function missingConfiguration(t) {
  const config = require('../../config');
  for (const key of ['cos', 'tencent']) {
    const descriptor = Object.getOwnPropertyDescriptor(config, key);
    Object.defineProperty(config, key, {configurable: true, get: () => ({})});
    t.after(() => Object.defineProperty(config, key, descriptor));
  }
}

const subtitle = '1\n00:00:00,000 --> 00:00:05,000\n今天我们一起观察市场变化，理解长期价值。\n';
const media = assetId => ({id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId}});
const script = (id, scriptKey) => ({id, kind: 'script', position: {x: 300, y: 0}, data: {scriptKey}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});

function canvasFixture(t, execute) {
  const {CanvasService} = require('./service');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-cos-preflight-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-cos-preflight-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), ...(execute ? {execute} : {})});
  const project = service.store.create('COS preflight fixture');
  const upload = (name, content) => {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(content)});
  };
  const update = graph => service.update(project.id, {graph, revision: service.get(project.id).revision});
  const run = async targetNodeId => {
    service.run(project.id, targetNodeId);
    await service.active.get(project.id).promise;
    return service.get(project.id);
  };
  return {service, project, upload, update, run};
}

test('missing COS configuration rejects a whole ASR workflow before transcode or project mutation', t => {
  missingConfiguration(t);
  let executeCount = 0;
  const f = canvasFixture(t, async () => {executeCount += 1; assert.fail('cloud preflight must run before the executor');});
  const source = f.upload('recording.mp4', 'fixture-video-bytes');
  f.update({nodes: [media(source.id), script('transcode', 'transcode'), script('asr', 'asr')], edges: [edge('source', 'transcode'), edge('transcode', 'asr')]});
  const before = f.service.get(f.project.id);
  assert.throws(() => f.service.run(f.project.id), error => error.status === 400 && error.code === 'COS_CONFIGURATION_MISSING');
  assert.equal(executeCount, 0);
  assert.equal(f.service.active.size, 0);
  assert.equal(f.service.get(f.project.id).revision, before.revision);
  assert.equal(f.service.get(f.project.id).run, null);
  assert.deepEqual(f.service.get(f.project.id), before);
});

test('local subtitle processing remains usable without COS configuration', async t => {
  missingConfiguration(t);
  const f = canvasFixture(t);
  const source = f.upload('local.srt', subtitle);
  f.update({nodes: [media(source.id), script('short', 'short_subtitle')], edges: [edge('source', 'short')]});
  const result = await f.run();
  assert.equal(result.run.status, 'completed');
  assert.equal(result.runtime.short.status, 'completed');
  assert.match(f.service.text(f.project.id, result.runtime.short.outputs[0].id), /观察市场变化/);
});

test('target runs can reuse an existing completed ASR result without requiring COS', async t => {
  missingConfiguration(t);
  const {executeScript} = require('./adapters');
  const executed = [];
  const f = canvasFixture(t, args => {
    executed.push(args.key);
    assert.equal(args.key, 'short_subtitle', 'the completed ASR ancestor must not execute');
    return executeScript(args);
  });
  const source = f.upload('source.mp3', 'fixture-audio-bytes');
  const savedSubtitle = f.upload('recognized.srt', subtitle);
  f.update({nodes: [media(source.id), script('asr', 'asr'), script('short', 'short_subtitle')], edges: [edge('source', 'asr'), edge('asr', 'short')]});
  const stored = f.service.get(f.project.id);
  const output = {...savedSubtitle, producerNodeId: 'asr'};
  stored.assets = stored.assets.map(asset => asset.id === output.id ? output : asset);
  stored.runtime.asr = {status: 'completed', outputs: [output]};
  f.service.store.save(stored);
  const result = await f.run('short');
  assert.deepEqual(executed, ['short_subtitle']);
  assert.equal(result.run.status, 'completed');
  assert.equal(result.runtime.asr.status, 'completed');
  assert.equal(result.runtime.asr.outputs[0].id, savedSubtitle.id);
  assert.equal(result.runtime.short.status, 'completed');
});

test('COS uploads reject missing configuration before opening or inspecting the input file', async t => {
  missingConfiguration(t);
  const {uploadToCos} = require('../../script/02_upload_cos');
  const stream = t.mock.method(fs, 'createReadStream', () => assert.fail('file stream must not open before COS configuration is validated'));
  const stat = t.mock.method(fs, 'statSync', () => assert.fail('input file must not be inspected before COS configuration is validated'));
  await assert.rejects(uploadToCos(path.join(os.tmpdir(), 'nonexistent-cos-fixture.mp3'), 'fixture/object.mp3'), error => error.code === 'COS_CONFIGURATION_MISSING');
  assert.equal(stream.mock.callCount(), 0);
  assert.equal(stat.mock.callCount(), 0);
});
