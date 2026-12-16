const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawnSync} = require('child_process');
const {timeToSeconds, createFfmpegProgressParser, progressSnapshot} = require('./media-progress');

test('FFmpeg machine output parser handles partial CRLF chunks and microsecond units', () => {
  const frames = [];
  const parser = createFfmpegProgressParser(frame => frames.push(frame));
  parser.write('out_time_us=1250');
  parser.write('000\r');
  parser.write('\nprogress=continue\r\nout_time_ms=2500000\r\npro');
  parser.write('gress=continue\nout_time=N/A\nprogress=end');
  parser.end();
  assert.deepEqual(frames, [
    {processedSeconds: 1.25, finished: false},
    {processedSeconds: 2.5, finished: false},
    {processedSeconds: null, finished: true}
  ]);
});

test('elapsed time supports FFmpeg timestamps and never treats unknown duration as zero percent', () => {
  assert.equal(timeToSeconds('01:02:03.250'), 3723.25);
  assert.equal(timeToSeconds('N/A'), null);
  assert.deepEqual(progressSnapshot(12, 24), {mode: 'percent', progress: 50, processedSeconds: 12, totalSeconds: 24});
  assert.equal(progressSnapshot(24, 24).progress, 99.9);
  assert.equal(progressSnapshot(50, 24).progress, 99.9);
  assert.equal(progressSnapshot(12, null).progress, null);
  assert.equal(progressSnapshot(null, 24).mode, 'indeterminate');
  assert.equal(progressSnapshot(null, null).progress, null);
});

test('progress events preserve old numeric callers and truthful stage metadata without forged fields', () => {
  const logger = require('../../utils/logger');
  const bus = require('../../utils/logBus');
  const events = [];
  const off = bus.subscribe('progress-contract-test', event => events.push(event));
  try {
    logger.progress('转码', 45, 'progress-contract-test', '正在转码');
    logger.progress('降噪', null, 'progress-contract-test', '模型推理', {mode: 'stages', completed: 1, total: 4, stage: '模型推理', engine: 'deepfilter', type: 'bad', progress: 99});
  } finally { off(); }
  assert.deepEqual(events[0], {type: 'progress', stepName: '转码', progress: 45, detail: '正在转码'});
  assert.equal(events[1].type, 'progress');
  assert.equal(events[1].progress, null);
  assert.equal(events[1].completed, 1);
  assert.equal(events[1].total, 4);
});

function installedFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (!spawnSync('ffmpeg', ['-version'], {windowsHide: true, timeout: 5000}).error) return 'ffmpeg';
  // WinGet installs can be available in the desktop session before the agent's
  // inherited PATH updates. Discover that known package without hardcoded IDs.
  const packages = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  if (process.env.LOCALAPPDATA && fs.existsSync(packages)) {
    for (const name of fs.readdirSync(packages).filter(name => name.startsWith('Gyan.FFmpeg_'))) {
      const directory = path.join(packages, name);
      for (const version of fs.readdirSync(directory).filter(name => name.startsWith('ffmpeg-'))) {
        const binary = path.join(directory, version, 'bin', 'ffmpeg.exe');
        if (fs.existsSync(binary)) return binary;
      }
    }
  }
  return 'ffmpeg';
}

test('real FFmpeg transcode and afftdn report measured progress before successful completion', async t => {
  const ffmpegBin = installedFfmpeg();
  const available = spawnSync(ffmpegBin, ['-version'], {windowsHide: true, timeout: 5000});
  if (available.error || available.status !== 0) return t.skip('FFmpeg is unavailable in this test process; parser and event-contract checks still run');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-media-progress-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('liveflow-media-progress-'));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const input = path.join(root, 'source.wav');
  const fixture = spawnSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', input], {windowsHide: true, timeout: 10000});
  assert.equal(fixture.status, 0, String(fixture.stderr));
  const original = fs.readFileSync(input);
  const logger = require('../../utils/logger');
  const originalMethods = {};
  for (const key of ['step', 'info', 'success', 'warn', 'error']) { originalMethods[key] = logger[key]; logger[key] = () => {}; }
  t.after(() => Object.assign(logger, originalMethods));
  const {settingsStore} = require('../../config/settingsStore');
  const {transcode, denoiseAudioFile} = require('../../script/01_transcode');
  const bus = require('../../utils/logBus');
  const events = [];
  const off = bus.subscribe('real-media-progress-test', event => { if (event.type === 'progress') events.push(event); });
  t.after(off);
  await settingsStore.scopedRun({FFMPEG_PATH: ffmpegBin, RNNOISE_MODEL_PATH: path.join(root, 'no-model.rnnn'), AUDIO_DENOISE_ENGINE: 'rnnoise'}, async () => {
    const output = await transcode(input, path.join(root, 'converted'), 'real-media-progress-test');
    assert.ok(fs.statSync(output).size > 0);
    const denoised = await denoiseAudioFile(output, path.join(root, 'denoised.mp3'), 'real-media-progress-test');
    assert.equal(denoised.ok, true);
    assert.equal(denoised.engine, 'afftdn');
  });
  for (const stepName of ['转码', '音频降噪']) {
    const reports = events.filter(event => event.stepName === stepName);
    assert.equal(reports.at(-1).progress, 100);
    assert.equal(reports.filter(event => event.progress === 100).length, 1);
    assert.ok(reports.slice(0, -1).every(event => event.progress === null || event.progress < 100));
    assert.ok(reports.some(event => event.processedSeconds > 0), `${stepName}: no actual elapsed-time reports`);
  }
  assert.deepEqual(fs.readFileSync(input), original);
});
