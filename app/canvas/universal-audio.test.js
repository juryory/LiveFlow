const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const {EventEmitter} = require('events');
const {PassThrough} = require('stream');
const {requestCancel, clearCancel, isCancellation} = require('../../utils/cancellation');

const ffmpeg = require('../../config').tools.ffmpegPath || 'ffmpeg';
const siblingProbe = path.isAbsolute(ffmpeg) ? path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : null;
const ffprobe = siblingProbe && fs.existsSync(siblingProbe) ? siblingProbe : 'ffprobe';

test.before(() => {
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});

function run(binary, args, options = {}) {
  const result = childProcess.spawnSync(binary, args, {windowsHide: true, timeout: 30000,
    maxBuffer: 16 * 1024 * 1024, ...options});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function fixture(t, duration = 2.25) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-universal-audio-'));
  t.after(() => {
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(resolved).startsWith('liveflow-universal-audio-'));
    fs.rmSync(resolved, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
  });
  const inputPath = path.join(root, 'synthesized-source.wav');
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    `aevalsrc=0.2*sin(2*PI*997*t)|0.15*sin(2*PI*431*t):s=44100:d=${duration}`,
    '-c:a', 'pcm_s16le', '-y', inputPath]);
  const input = {path: inputPath, type: 'audio', format: 'wav', collection: false, name: 'Synthetic tones.wav'};
  const execute = (parameters, label = 'output') => require('./universal-audio').executeTranscode({input,
    workDir: path.join(root, label), taskId: `universal-audio-${path.basename(root)}-${label}`, parameters});
  return {root, input, execute};
}

function probe(file) {
  return JSON.parse(run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {encoding: 'utf8'}));
}
function decodedPcm(file) {
  return run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1']);
}

test('real transcodes emit MP3, WAV and FLAC with the requested audio parameters', async t => {
  const f = fixture(t);
  for (const format of ['mp3', 'wav', 'flac']) {
    const artifact = await f.execute({outputFormat: format, bitrate: 128, sampleRate: '48000', channels: '1',
      highpass: 120, lowpass: 13000, normalize: 'yes', loudness: -16, truePeak: -1.5, loudnessRange: 11,
      segmentSeconds: 600, concurrency: 1}, format);
    assert.equal(artifact.type, 'audio');
    assert.equal(artifact.format, format);
    assert.equal(path.extname(artifact.path), `.${format}`);
    const info = probe(artifact.path), audio = info.streams.find(stream => stream.codec_type === 'audio');
    assert.equal(audio.sample_rate, '48000');
    assert.equal(audio.channels, 1);
    assert.equal(audio.codec_name, {mp3: 'mp3', wav: 'pcm_s16le', flac: 'flac'}[format]);
    assert.ok(Number(info.format.duration) > 2);
    if (format === 'mp3') assert.equal(Number(audio.bit_rate), 128000);
  }
});

test('parallel segmentation preserves native PCM samples and exact boundaries without filters', async t => {
  const f = fixture(t, 12.25);
  const parameters = {outputFormat: 'wav', sampleRate: '44100', channels: '2', highpass: 0, lowpass: 0,
    normalize: 'no', segmentSeconds: 5};
  const single = await f.execute({...parameters, concurrency: 1}, 'single');
  const parallel = await f.execute({...parameters, concurrency: 3}, 'parallel');
  const originalPcm = decodedPcm(f.input.path), singlePcm = decodedPcm(single.path), parallelPcm = decodedPcm(parallel.path);
  const sampleFrames = Math.round(12.25 * 44100), bytesPerFrame = 2 * 2;
  assert.equal(singlePcm.length, sampleFrames * bytesPerFrame);
  assert.equal(parallelPcm.length, sampleFrames * bytesPerFrame);
  assert.deepEqual(singlePcm, originalPcm);
  assert.deepEqual(parallelPcm, singlePcm);
  for (const second of [5, 10]) {
    const boundary = second * 44100 * bytesPerFrame;
    assert.deepEqual(parallelPcm.subarray(boundary - 64, boundary + 64), originalPcm.subarray(boundary - 64, boundary + 64));
  }
  const info = probe(parallel.path).streams.find(stream => stream.codec_type === 'audio');
  assert.equal(info.sample_rate, '44100');assert.equal(info.channels, 2);
});

test('parallel extraction from synthetic MP4 AAC preserves length and alignment at compressed segment boundaries', async t => {
  const f = fixture(t, 12.25), videoPath = path.join(f.root, 'synthetic-video.mp4');
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=c=black:s=16x16:r=4:d=12.25', '-i', f.input.path, '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'mpeg4', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-y', videoPath]);
  const input = {...f.input, path: videoPath, type: 'video', format: 'mp4'};
  const parameters = {outputFormat: 'wav', sampleRate: '44100', channels: '2', highpass: 0, lowpass: 0,
    normalize: 'no', segmentSeconds: 5};
  const {executeTranscode} = require('./universal-audio');
  const single = await executeTranscode({input, workDir: path.join(f.root, 'video-single'),
    taskId: 'synthetic-video-single', parameters: {...parameters, concurrency: 1}});
  const parallel = await executeTranscode({input, workDir: path.join(f.root, 'video-parallel'),
    taskId: 'synthetic-video-parallel', parameters: {...parameters, concurrency: 3}});
  const originalPcm = decodedPcm(videoPath), singlePcm = decodedPcm(single.path), parallelPcm = decodedPcm(parallel.path);
  assert.deepEqual(singlePcm, originalPcm);
  assert.equal(parallelPcm.length, singlePcm.length, 'AAC encoder padding must not add or remove audio between paths');
  for (const second of [5, 10]) {
    const boundary = second * 44100 * 4;
    let maximumDelta = 0;
    for (let offset = boundary - 2048; offset < boundary + 2048; offset += 2) {
      maximumDelta = Math.max(maximumDelta, Math.abs(parallelPcm.readInt16LE(offset) - singlePcm.readInt16LE(offset)));
    }
    assert.ok(maximumDelta <= 2, `AAC samples around ${second}s must retain alignment; largest PCM delta was ${maximumDelta}`);
  }
});

test('parallel pieces decode without global filters and the final encode applies them once', async t => {
  const f = fixture(t, 12.25), commands = [];
  const originalSpawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (binary, args, options) => {
    commands.push({binary, args: [...args], options});
    return originalSpawn(binary, args, options);
  });
  await f.execute({outputFormat: 'mp3', bitrate: 128, sampleRate: '48000', channels: '1', highpass: 120,
    lowpass: 13000, normalize: 'yes', loudness: -16, truePeak: -1.5, loudnessRange: 11,
    segmentSeconds: 5, concurrency: 3}, 'filters');
  const pieces = commands.filter(command => command.args.some(arg => String(arg).includes('atrim=')));
  assert.ok(pieces.length >= 3, 'a 12.25-second source should be decoded in at least three pieces');
  for (const command of pieces) {
    const args = command.args.join(' ');
    assert.doesNotMatch(args, /highpass|lowpass|loudnorm/);
    assert.ok(command.args.includes('pcm_f32le'));
    assert.equal(command.options.windowsHide, true);
  }
  const globallyFiltered = commands.filter(command => /highpass|lowpass|loudnorm/.test(command.args.join(' ')));
  assert.equal(globallyFiltered.length, 1);
  const finalArgs = globallyFiltered[0].args.join(' ');
  assert.match(finalArgs, /highpass/);assert.match(finalArgs, /lowpass/);assert.match(finalArgs, /loudnorm/);
});

test('pre-cancelled transcodes spawn no process and leave no output', async t => {
  const f = fixture(t), taskId = `cancel-before-${path.basename(f.root)}`, workDir = path.join(f.root, 'cancel-before');
  t.after(() => clearCancel(taskId));
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('pre-cancelled jobs cannot start a process'));
  requestCancel(taskId);
  await assert.rejects(require('./universal-audio').executeTranscode({input: f.input, workDir, taskId,
    parameters: {outputFormat: 'mp3'}}), isCancellation);
  assert.equal(spawn.mock.callCount(), 0);
  assert.ok(!fs.existsSync(workDir) || fs.readdirSync(workDir).length === 0);
});

test('cancelling an active parallel transcode kills its child processes and removes staging', async t => {
  const f = fixture(t, 12.25), taskId = `cancel-active-${path.basename(f.root)}`, workDir = path.join(f.root, 'cancel-active');
  t.after(() => clearCancel(taskId));
  const originalSpawn = childProcess.spawn, children = [];
  let entered;
  const encodingStarted = new Promise(resolve => { entered = resolve; });
  t.mock.method(childProcess, 'spawn', (binary, args, options) => {
    if (/ffprobe(?:\.exe)?$/i.test(binary)) return originalSpawn(binary, args, options);
    const child = new EventEmitter();
    child.stdout = new PassThrough();child.stderr = new PassThrough();child.stdin = new PassThrough();
    child.killed = false;
    child.kill = signal => {
      child.killed = true;
      process.nextTick(() => child.emit('close', null, signal));
      return true;
    };
    children.push(child);
    const partial = args.at(-1);
    if (typeof partial === 'string' && path.isAbsolute(partial)) {
      fs.mkdirSync(path.dirname(partial), {recursive: true});fs.writeFileSync(partial, 'partial mock audio');
    }
    entered();
    return child;
  });
  const pending = require('./universal-audio').executeTranscode({input: f.input, workDir, taskId,
    parameters: {outputFormat: 'wav', highpass: 0, lowpass: 0, normalize: 'no', segmentSeconds: 5, concurrency: 3}});
  const rejection = assert.rejects(pending, isCancellation);
  await encodingStarted;
  requestCancel(taskId);
  await rejection;
  assert.ok(children.length > 0);
  assert.ok(children.every(child => child.killed));
  assert.ok(!fs.existsSync(workDir) || fs.readdirSync(workDir).length === 0,
    'cancelled work must remove its temporary pieces and partial output');
});
