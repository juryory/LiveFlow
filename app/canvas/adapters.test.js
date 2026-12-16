const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { executeScript } = require('./adapters');

let root;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-canvas-adapters-'));
  // Keep script tests from rotating application logs or emitting UI events.
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});
after(() => {
  const expected = path.resolve(os.tmpdir()) + path.sep;
  assert.ok(path.resolve(root).startsWith(expected));
  assert.ok(path.basename(root).startsWith('liveflow-canvas-adapters-'));
  fs.rmSync(root, { recursive: true, force: true });
});

function write(name, content) {
  const file = path.join(root, name);
  fs.writeFileSync(file, content, 'utf8');
  return file;
}
function subtitleInput(name = '直播.srt') {
  return { path: write(name, '1\n00:00:00,000 --> 00:00:05,000\n今天我们一起观察市场变化，理解长期价值。\n\n2\n00:00:05,000 --> 00:00:09,000\n保持耐心，关注资金流向。\n'), type: 'document', format: 'srt', collection: false };
}
function run(key, input, name = key) {
  return executeScript({ key, input, workDir: path.join(root, name), taskId: 'canvas-test' });
}

test('existing subtitle scripts execute a real split → merge → transcript chain', async () => {
  const source = subtitleInput();
  const original = fs.readFileSync(source.path, 'utf8');
  const split = await run('split_srt', source);
  assert.equal(split.collection, true);
  const paired = await run('merge_srt', split);
  assert.equal(paired.format, 'srt');
  const result = await run('full_transcript', paired);
  assert.equal(result.type, 'document');
  assert.equal(result.collection, false);
  const transcript = fs.readFileSync(result.path, 'utf8');
  assert.match(transcript, /今天我们一起观察市场变化/);
  assert.match(transcript, /保持耐心/);
  assert.equal(fs.readFileSync(source.path, 'utf8'), original);
  assert.ok(JSON.parse(fs.readFileSync(path.join(paired.path, 'metadata.json'))).pairs);
});

test('short subtitle output is a separate, nonempty SRT in its node directory', async () => {
  const input = subtitleInput('short-input.srt');
  const result = await run('short_subtitle', input);
  assert.notEqual(result.path, input.path);
  const { parseSrt } = require('../../utils/helpers');
  const subs = parseSrt(fs.readFileSync(result.path, 'utf8'));
  assert.ok(subs.length >= 2);
  assert.equal(subs[0].startTime, 0);
  assert.equal(subs[subs.length - 1].endTime, 9);
});

test('BOM and Windows CRLF subtitle imports retain every cue through both subtitle paths', async () => {
  const source = {
    path: write('windows.srt', '\uFEFF1\r\n00:00:00,000 --> 00:00:04,000\r\n第一段市场观察。\r\n\r\n2\r\n00:00:04,000 --> 00:00:08,000\r\n第二段长期价值。\r\n\r\n3\r\n00:00:08,000 --> 00:00:12,000\r\n第三段理性判断。\r\n'),
    type: 'document', format: 'srt', collection: false
  };
  const original = fs.readFileSync(source.path);
  const split = await run('split_srt', source, 'windows-split');
  const paired = await run('merge_srt', split, 'windows-merge');
  const result = await run('full_transcript', paired, 'windows-transcript');
  const transcript = fs.readFileSync(result.path, 'utf8');
  for (const text of ['第一段市场观察。', '第二段长期价值。', '第三段理性判断。']) assert.ok(transcript.includes(text));
  const short = await run('short_subtitle', source, 'windows-short');
  const cues = require('../../utils/helpers').parseSrt(fs.readFileSync(short.path, 'utf8'));
  assert.equal(cues.length, 3);
  assert.equal(cues.at(-1).endTime, 12);
  assert.deepEqual(fs.readFileSync(source.path), original);
});

test('nonpositive or invalid split durations fail before entering the legacy splitting loop', async (t) => {
  const { settingsStore } = require('../../config/settingsStore');
  const original = settingsStore.get('SRT_SEGMENT_MINUTES', 20);
  t.after(() => settingsStore.set('SRT_SEGMENT_MINUTES', original));
  const input = subtitleInput('invalid-duration.srt');
  for (const value of [0, -1, 'invalid']) {
    settingsStore.set('SRT_SEGMENT_MINUTES', String(value));
    await assert.rejects(run('split_srt', input, `invalid-duration-${value}`), /拆分时长必须为大于 0/);
  }
});

test('markdown becomes a real HTML artifact and reruns cannot overwrite earlier output', async () => {
  const input = { path: write('article.md', '# 市场观察\n\n**关注价值**，理性判断。'), type: 'document', format: 'md' };
  const first = await run('render_html', input, 'render-one');
  const original = fs.readFileSync(first.path, 'utf8');
  assert.equal(first.type, 'webpage');
  assert.match(original, /<h1>市场观察<\/h1>/);
  assert.match(original, /<strong>关注价值<\/strong>/);
  fs.writeFileSync(input.path, '# 新版本');
  const second = await run('render_html', input, 'render-two');
  assert.notEqual(first.path, second.path);
  assert.equal(fs.readFileSync(first.path, 'utf8'), original);
});

test('invalid media connections and unregistered script keys are rejected before execution', async () => {
  const input = subtitleInput('invalid-type.srt');
  await assert.rejects(run('render_html', input), /输入类型不匹配/);
  await assert.rejects(run('short_subtitle', { ...input, collection: true }), /输入类型不匹配/);
  await assert.rejects(run('../../script/14_cleanup', input), /未知的工作流节点/);
});

test('subtitle metadata cannot reference a file outside its collection', async () => {
  const dir = path.join(root, 'bad-collection');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ segments: [{ index: 1, srt: '../直播.srt', txt: '../article.md' }] }));
  await assert.rejects(run('merge_srt', { path: dir, type: 'document', format: 'srt', collection: true }, 'reject-traversal'), /非法文件引用/);
});
