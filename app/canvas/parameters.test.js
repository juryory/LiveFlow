const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {parameterSchema, normalizeParameters} = require('./parameters');
const {settingsStore} = require('../../config/settingsStore');
const {executeScript} = require('./adapters');

let root;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-parameters-'));
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});
after(() => {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(root).startsWith('liveflow-canvas-parameters-'));
  fs.rmSync(root, {recursive: true, force: true});
});

function source(name, content) {
  const file = path.join(root, name);
  fs.writeFileSync(file, content, 'utf8');
  return {path: file, type: 'document', format: 'srt', collection: false};
}
function run(key, input, parameters, name) {
  return executeScript({key, input, parameters, workDir: path.join(root, name), taskId: 'parameter-test'});
}

test('node parameter validation strictly rejects unknown keys, wrong types and bounds', () => {
  for (const raw of [{path: '/secret'}, {maxChars: '8'}, {maxChars: 3}, {maxChars: 81}, {maxChars: 8.5}, {maxChars: Infinity}, {maxChars: null}]) {
    assert.throws(() => normalizeParameters('short_subtitle', raw), error => error.status === 400);
  }
  assert.throws(() => normalizeParameters('article', {prompt: 'x'.repeat(20001)}), /长度/);
  assert.throws(() => normalizeParameters('cover', {imageSize: 'not-a-size'}), /选项/);
  assert.throws(() => normalizeParameters('transcode', {sampleRate: 48000}), /选项无效/);
  assert.deepEqual(normalizeParameters('transcode', {sampleRate:'48000'}), {sampleRate:'48000'});
  assert.deepEqual(normalizeParameters('article', {temperature: 0, topP: 0, prompt: '  '}), {temperature: 0, topP: 0});
  assert.deepEqual(normalizeParameters('split_srt', {}), {});
});

test('short subtitle maxChars changes actual output while keeping source and global settings', async () => {
  const input = source('short.srt', '1\n00:00:00,000 --> 00:00:12,000\n今天我们一起观察市场变化理解长期价值保持理性判断关注行业发展以及企业基本面\n');
  const original = fs.readFileSync(input.path);
  const eight = await run('short_subtitle', input, {maxChars: 8}, 'eight');
  const sixteen = await run('short_subtitle', input, {}, 'sixteen');
  const parse = require('../../utils/helpers').parseSrt;
  const eightCues = parse(fs.readFileSync(eight.path, 'utf8'));
  const sixteenCues = parse(fs.readFileSync(sixteen.path, 'utf8'));
  assert.ok(eightCues.every(cue => Array.from(cue.text).length <= 8));
  assert.ok(sixteenCues.some(cue => Array.from(cue.text).length > 8));
  assert.ok(eightCues.length > sixteenCues.length);
  assert.equal(eightCues.at(-1).endTime, 12);
  assert.deepEqual(fs.readFileSync(input.path), original);
});

test('per-node splitting durations change real segments independently of global defaults', async () => {
  const input = source('minutes.srt', '1\n00:00:00,000 --> 00:00:05,000\n第一部分\n\n2\n00:01:02,000 --> 00:01:06,000\n第二部分\n\n3\n00:02:05,000 --> 00:02:10,000\n第三部分\n');
  const globalValue = settingsStore.get('SRT_SEGMENT_MINUTES', 20);
  const one = await run('split_srt', input, {segmentMinutes: 1, overlapMinutes: 0}, 'one-minute');
  const three = await run('split_srt', input, {segmentMinutes: 3, overlapMinutes: 0}, 'three-minutes');
  const meta = artifact => JSON.parse(fs.readFileSync(path.join(artifact.path, 'metadata.json')));
  assert.equal(meta(one).segments.length, 3);
  assert.equal(meta(three).segments.length, 1);
  assert.equal(settingsStore.get('SRT_SEGMENT_MINUTES', 20), globalValue);
});

test('simultaneous async scopes and nested scopes keep settings isolated', async () => {
  const beforeValue = settingsStore.get('AI_TEMPERATURE', 0.7);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const values = await Promise.all([
    settingsStore.scopedRun({AI_TEMPERATURE: 0.2}, async () => {
      await delay(15);
      assert.equal(settingsStore.get('AI_TEMPERATURE'), 0.2);
      assert.equal(parameterSchema('article').find(field => field.key === 'temperature').default, 0.2);
      assert.equal(await settingsStore.scopedRun({AI_TEMPERATURE: 1.4}, async () => settingsStore.get('AI_TEMPERATURE')), 1.4);
      return settingsStore.get('AI_TEMPERATURE');
    }),
    settingsStore.scopedRun({AI_TEMPERATURE: 0.9}, async () => {
      await delay(5);
      return settingsStore.get('AI_TEMPERATURE');
    })
  ]);
  assert.deepEqual(values, [0.2, 0.9]);
  assert.equal(settingsStore.get('AI_TEMPERATURE', 0.7), beforeValue);
});

test('node prompt overrides are scoped to that invocation', async () => {
  const {loadPrompt} = require('../../script/06_gen_summary');
  const original = loadPrompt('分段总结提示词');
  const result = await settingsStore.scopedRun({CANVAS_NODE_PROMPT: '只概括风险与机会。'}, async () => {
    await Promise.resolve();
    return loadPrompt('分段总结提示词');
  });
  assert.equal(result, '只概括风险与机会。');
  assert.equal(loadPrompt('分段总结提示词'), original);
});
