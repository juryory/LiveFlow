const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const {SAMPLE_RATE, planDfnSegments, dfnCompletionSnapshot, runDfnQueue, pcmWavSamples} = require('./dfn-progress');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-dfn-detail-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^liveflow-dfn-detail-/);
    fs.rmSync(root, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
  });
  return root;
}
function wave(samples, {channels = 1, rate = SAMPLE_RATE} = {}) {
  const header = Buffer.alloc(44), size = samples * 2;
  header.write('RIFF'); header.writeUInt32LE(size + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(size, 40);
  return Buffer.concat([header, Buffer.alloc(size)]);
}

test('30-second pieces partition every retained source sample, including non-round durations and short input', () => {
  for (const duration of [0.01, 1, 29.999, 30, 30.001, 65 + 1 / SAMPLE_RATE, 4 * 60 * 60]) {
    const segments = planDfnSegments(duration);
    const total = Math.round(duration * SAMPLE_RATE);
    assert.equal(segments[0].startSample, 0);
    assert.equal(segments.at(-1).endSample, total);
    assert.equal(segments.reduce((sum, piece) => sum + piece.cropEndSample - piece.cropStartSample, 0), total);
    for (let index = 0; index < segments.length; index += 1) {
      const piece = segments[index];
      assert.ok(piece.endSample > piece.startSample);
      assert.ok(piece.endSample - piece.startSample <= 30 * SAMPLE_RATE);
      assert.equal(piece.inStartSample, Math.max(0, piece.startSample - 2 * SAMPLE_RATE));
      assert.equal(piece.inEndSample + piece.padEndSamples, piece.endSample + 2 * SAMPLE_RATE);
      if (index) assert.equal(piece.startSample, segments[index - 1].endSample);
    }
  }
  for (const duration of [0, -1, NaN, Infinity, 100001 * 30]) assert.throws(() => planDfnSegments(duration));
});

test('inference percent measures completed retained audio, not segment count, overlap or wall-clock guesses', () => {
  const pieces = planDfnSegments(65);
  const lastOnly = dfnCompletionSnapshot(pieces, [2, 2]);
  assert.equal(lastOnly.completed, 1);
  assert.equal(lastOnly.processedSeconds, 5);
  assert.equal(lastOnly.totalSeconds, 65);
  assert.equal(lastOnly.progress, 5 / 65 * 100);
  const outOfOrder = dfnCompletionSnapshot(pieces, [2, 0]);
  assert.equal(outOfOrder.processedSeconds, 35);
  assert.equal(outOfOrder.completed, 2);
  assert.equal(outOfOrder.progressBasis, 'completed-audio');
  assert.equal(outOfOrder.segmentSeconds, 30);
  assert.equal(dfnCompletionSnapshot(pieces, [0, 1, 2]).progress, 99.9);
  assert.equal(dfnCompletionSnapshot(pieces, []).progress, 0);
});

test('custom segment sizes retain exact samples and expose the configured progress granularity', () => {
  for (const seconds of [5, 17, 60, 300]) {
    const pieces = planDfnSegments(601.001, seconds);
    const snapshot = dfnCompletionSnapshot(pieces, [0]);
    assert.equal(snapshot.segmentSeconds, seconds);
    assert.equal(snapshot.total, Math.ceil(Math.round(601.001 * SAMPLE_RATE) / (seconds * SAMPLE_RATE)));
    assert.equal(snapshot.processedSeconds, seconds);
    assert.equal(pieces.reduce((sum, piece) => sum + piece.endSample - piece.startSample, 0), Math.round(601.001 * SAMPLE_RATE));
  }
  for (const seconds of [4, 301, 5.5, NaN, Infinity, '30']) assert.throws(() => planDfnSegments(60, seconds), /5 至 300/);
});

test('DeepFilterNet settings validate segment bounds and keep per-run concurrency/granularity scoped', () => {
  const {settingsStore} = require('../../config/settingsStore');
  const {saveSettings} = require('./settings-router');
  const config = require('../../config');
  const before = settingsStore.getAll();
  const memory = {};
  settingsStore.init({getAll: () => memory, setMany: patch => Object.assign(memory, patch)});
  try {
    for (const value of [4, 301, 5.5, '']) assert.throws(() => saveSettings({settings: {DEEPFILTER_SEGMENT_SECONDS: value}}));
    for (const value of [0, 5, 1.5]) assert.throws(() => saveSettings({settings: {DEEPFILTER_CHUNKS: value}}));
    saveSettings({settings: {DEEPFILTER_SEGMENT_SECONDS: 60, DEEPFILTER_CHUNKS: 2}});
    assert.equal(config.audio.deepfilterSegmentSeconds, 60);
    assert.equal(config.audio.deepfilterChunks, 2);
    settingsStore.scopedRun({DEEPFILTER_SEGMENT_SECONDS: 5, DEEPFILTER_CHUNKS: 4}, () => {
      assert.equal(config.audio.deepfilterSegmentSeconds, 5);
      assert.equal(config.audio.deepfilterChunks, 4);
    });
    assert.equal(config.audio.deepfilterSegmentSeconds, 60);
    assert.equal(config.audio.deepfilterChunks, 2);
  } finally {settingsStore.init({getAll: () => before});}
});

test('bounded workers preserve source order despite out-of-order completion and never exceed four processes', async () => {
  const pieces = Array.from({length: 13}, (_, index) => ({index}));
  let active = 0, maximum = 0;
  const result = await runDfnQueue(pieces, 99, async piece => {
    active += 1; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, (4 - piece.index % 4) * 2));
    active -= 1; return piece.index;
  });
  assert.equal(maximum, 4);
  assert.equal(active, 0);
  assert.deepEqual(result, pieces.map(piece => piece.index));
});

test('a failing or cancelled worker stops scheduling and waits for other active workers before cleanup', async () => {
  const started = [], completed = [];
  await assert.rejects(runDfnQueue([0, 1, 2, 3], 2, async index => {
    started.push(index);
    if (index === 0) throw new Error('fixture inference failure');
    await new Promise(resolve => setTimeout(resolve, 15)); completed.push(index);
  }), /fixture inference failure/);
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(completed, [1]);
  let executed = 0;
  const cancellation = Object.assign(new Error('cancelled'), {cancelled: true});
  await assert.rejects(runDfnQueue([0, 1, 2], 2, async () => executed++, () => {throw cancellation;}), error => error === cancellation);
  assert.equal(executed, 0);
});

test('PCM validation checks actual WAV samples and rejects truncated or incompatible output', t => {
  const root = fixture(t), file = path.join(root, 'piece.wav');
  fs.writeFileSync(file, wave(1234)); assert.equal(pcmWavSamples(file), 1234);
  fs.writeFileSync(file, wave(1234).subarray(0, 100)); assert.throws(() => pcmWavSamples(file), /不完整/);
  fs.writeFileSync(file, wave(1234, {channels: 2})); assert.throws(() => pcmWavSamples(file), /48kHz/);
  fs.writeFileSync(file, 'not wav'); assert.throws(() => pcmWavSamples(file), /WAV/);
});

test('real native DeepFilterNet emits measured piece progress, retains exact boundaries and removes its staging tree', async t => {
  const projectRoot = path.resolve(__dirname, '..', '..');
  const ffmpegBin = path.join(projectRoot, 'data', 'tools', 'ffmpeg', '6.1.1', 'ffmpeg.exe');
  const dfnBin = path.join(projectRoot, 'data', 'tools', 'deepfilter', '0.5.6', 'deep-filter.exe');
  if (process.platform !== 'win32' || !fs.existsSync(ffmpegBin) || !fs.existsSync(dfnBin)) return t.skip('Managed native tools are unavailable; pure planner/queue/sample tests still run');
  const root = fixture(t), input = path.join(root, 'source.wav'), output = path.join(root, 'denoised.mp3');
  const generated = spawnSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=31.123', '-ac', '1', input], {windowsHide: true, timeout: 10000});
  assert.equal(generated.status, 0, String(generated.stderr));
  const {settingsStore} = require('../../config/settingsStore');
  const logger = require('../../utils/logger'), originalMethods = {};
  for (const key of ['step', 'info', 'success', 'warn', 'error']) {originalMethods[key] = logger[key]; logger[key] = () => {};}
  t.after(() => Object.assign(logger, originalMethods));
  const bus = require('../../utils/logBus'), events = [];
  const off = bus.subscribe('dfn-real-detail-test', event => {if (event.type === 'progress') events.push(event);});
  t.after(off);
  const {denoiseAudioFile} = require('../../script/01_transcode');
  const result = await settingsStore.scopedRun({FFMPEG_PATH: ffmpegBin, DEEPFILTER_BIN: dfnBin,
    AUDIO_DENOISE_ENGINE: 'deepfilter', DEEPFILTER_CHUNKS: '2', DEEPFILTER_SEGMENT_SECONDS: '30'}, () => denoiseAudioFile(input, output, 'dfn-real-detail-test'));
  assert.deepEqual(result, {ok: true, engine: 'deepfilter'});
  assert.ok(fs.statSync(output).size > 0);
  const decoded = path.join(root, 'decoded.wav');
  const decodedResult = spawnSync(ffmpegBin, ['-y', '-i', output, '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', decoded], {windowsHide: true, timeout: 10000});
  assert.equal(decodedResult.status, 0, String(decodedResult.stderr));
  assert.equal(pcmWavSamples(decoded), Math.round(31.123 * SAMPLE_RATE));
  const measured = events.filter(event => event.progressBasis === 'completed-audio');
  assert.ok(measured.some(event => event.completed === 0 && event.total === 2));
  assert.ok(measured.some(event => event.completed === 1 && event.progress > 0 && event.progress < 100));
  const complete = measured.findLast(event => event.completed === 2);
  assert.equal(complete.processedSeconds, Math.round(31.123 * SAMPLE_RATE) / SAMPLE_RATE);
  assert.equal(complete.totalSeconds, complete.processedSeconds);
  assert.equal(events.at(-1).progress, 100);
  assert.equal(events.at(-1).engine, 'deepfilter');
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('__dfn_')), []);
  const customEvents = [], customOutput = path.join(root, 'custom.mp3');
  const offCustom = bus.subscribe('dfn-custom-detail-test', event => {if (event.type === 'progress') customEvents.push(event);});
  try {
    const custom = await settingsStore.scopedRun({FFMPEG_PATH: ffmpegBin, DEEPFILTER_BIN: dfnBin,
      AUDIO_DENOISE_ENGINE: 'deepfilter', DEEPFILTER_CHUNKS: '3', DEEPFILTER_SEGMENT_SECONDS: '5'},
    () => denoiseAudioFile(input, customOutput, 'dfn-custom-detail-test'));
    assert.equal(custom.engine, 'deepfilter');
  } finally {offCustom();}
  const customMeasured = customEvents.filter(event => event.progressBasis === 'completed-audio');
  assert.ok(customMeasured.length > 0);
  assert.ok(customMeasured.every(event => event.segmentSeconds === 5 && event.total === 7));
  assert.equal(customMeasured.at(-1).completed, 7);
  const customDecoded = path.join(root, 'custom-decoded.wav');
  const customDecodedResult = spawnSync(ffmpegBin, ['-y', '-i', customOutput, '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', customDecoded], {windowsHide: true, timeout: 10000});
  assert.equal(customDecodedResult.status, 0, String(customDecodedResult.stderr));
  assert.equal(pcmWavSamples(customDecoded), Math.round(31.123 * SAMPLE_RATE));
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('__dfn_')), []);
  const failedEvents = [];
  const offFailed = bus.subscribe('dfn-failure-detail-test', event => {if (event.type === 'progress') failedEvents.push(event);});
  try {
    const fallback = await settingsStore.scopedRun({FFMPEG_PATH: ffmpegBin, DEEPFILTER_BIN: path.join(root, 'missing-dfn.exe'),
      AUDIO_DENOISE_ENGINE: 'deepfilter', RNNOISE_MODEL_PATH: path.join(root, 'missing.rnnn')},
    () => denoiseAudioFile(input, path.join(root, 'fallback.mp3'), 'dfn-failure-detail-test'));
    assert.equal(fallback.engine, 'afftdn');
  } finally {offFailed();}
  assert.equal(failedEvents.some(event => event.engine === 'deepfilter' && event.progress === 100), false);
  assert.equal(failedEvents.at(-1).engine, 'afftdn');
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('__dfn_')), []);
});
