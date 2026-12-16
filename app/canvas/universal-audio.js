const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const childProcess = require('child_process');
const config = require('../../config');
const logger = require('../../utils/logger');
const {throwIfCancelled} = require('../../utils/cancellation');
const {createFfmpegProgressParser, progressSnapshot} = require('./media-progress');

function audioParameters(parameters = {}) {
  const value = {outputFormat: 'mp3', bitrate: 128, sampleRate: '48000', channels: '1', highpass: 120,
    lowpass: 13000, normalize: 'yes', loudness: -16, truePeak: -1.5, loudnessRange: 11,
    segmentSeconds: 600, concurrency: 1, ...parameters};
  if (!['mp3', 'wav', 'flac'].includes(value.outputFormat) || !['yes', 'no'].includes(value.normalize)
    || !['16000', '24000', '44100', '48000'].includes(String(value.sampleRate))
    || !['1', '2'].includes(String(value.channels))) throw new Error('转码格式、采样率或声道参数无效');
  for (const [key, minimum, maximum, integer] of [['bitrate', 32, 320, true], ['highpass', 0, 20000],
    ['lowpass', 0, 48000], ['loudness', -36, -5], ['truePeak', -9, 0], ['loudnessRange', 1, 20],
    ['segmentSeconds', 5, 3600, true], ['concurrency', 1, 4, true]]) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] < minimum || value[key] > maximum
      || integer && !Number.isInteger(value[key])) throw new Error(`转码参数 ${key} 无效`);
  }
  return value;
}

function buildAudioFilters(parameters = {}) {
  const value = audioParameters(parameters), filters = [];
  if (value.highpass > 0) filters.push(`highpass=f=${value.highpass}`);
  if (value.lowpass > 0) filters.push(`lowpass=f=${value.lowpass}`);
  if (value.normalize === 'yes') filters.push(`loudnorm=I=${value.loudness}:TP=${value.truePeak}:LRA=${value.loudnessRange}`);
  return filters;
}

/** Decode at the source sample rate; resample, filter and encode only once. */
function planAudioSegments(duration, sampleRate, segmentSeconds = 600) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(sampleRate) || sampleRate <= 0
    || !Number.isInteger(segmentSeconds) || segmentSeconds < 5 || segmentSeconds > 3600) throw new Error('无法按音频时长规划转码分片');
  const totalSamples = Math.round(duration * sampleRate), partSamples = segmentSeconds * sampleRate;
  if (!Number.isSafeInteger(totalSamples) || totalSamples < 1 || Math.ceil(totalSamples / partSamples) > 100000) {
    throw new Error('音频时长或分片数超出可处理范围');
  }
  const count = Math.ceil(totalSamples / partSamples);
  return Array.from({length: count}, (_, index) => {
    const startSample = index * partSamples, endSample = Math.min(totalSamples, startSample + partSamples);
    const seekSample = Math.max(0, startSample - sampleRate);
    return {index, startSample, endSample, seekSample, cropStartSample: startSample - seekSample,
      cropEndSample: endSample - seekSample, last: index === count - 1};
  });
}

/** Every spawned probe/decoder is cancellable, including sibling workers. */
function processRunner(taskId) {
  const active = new Set();
  let failure;
  const abort = error => {
    failure ||= error;
    for (const child of active) {
      try { child.kill('SIGKILL'); } catch (_) { /* A child may have exited before its close event. */ }
    }
  };
  const checkpoint = () => {
    if (failure) throw failure;
    try { throwIfCancelled(taskId); } catch (error) { abort(error); throw error; }
  };
  const timer = setInterval(() => { try { checkpoint(); } catch (_) { /* Await close before releasing files. */ } }, 100);
  const run = (binary, args, {onProgress, capture = false} = {}) => new Promise((resolve, reject) => {
    try { checkpoint(); } catch (error) { reject(error); return; }
    let child;
    try { child = childProcess.spawn(binary, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}); }
    catch (error) { abort(error); reject(error); return; }
    active.add(child);
    let stderr = '', stdout = '', settled = false;
    const parser = onProgress ? createFfmpegProgressParser(onProgress) : null;
    child.stdout.on('data', chunk => {
      parser?.write(chunk);
      if (capture) stdout = (stdout + chunk).slice(-1024 * 1024);
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-64000); });
    const finish = error => {
      if (settled) return;
      settled = true;active.delete(child);parser?.end();
      try { checkpoint(); } catch (cancelled) { error = cancelled; }
      if (error) { abort(error); reject(failure); } else resolve(stdout);
    };
    child.once('error', finish);
    child.once('close', (code, signal) => finish(code === 0 ? null
      : new Error(`音频转码进程失败（${signal || code}）：${stderr.trim().slice(-2000)}`)));
  });
  return {run, checkpoint, abort, close: () => clearInterval(timer)};
}

async function probeAudio(runner, ffmpeg, input) {
  const candidate = path.join(path.dirname(ffmpeg), `ffprobe${path.extname(ffmpeg)}`);
  const ffprobe = path.dirname(ffmpeg) !== '.' && fs.existsSync(candidate) ? candidate : 'ffprobe';
  const data = JSON.parse(await runner.run(ffprobe, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate,channels,duration,duration_ts,time_base:format=duration', '-of', 'json', input], {capture: true}));
  const stream = data.streams?.[0];
  if (!stream) throw new Error('输入素材没有可读取的音轨');
  const streamDuration = Number(stream.duration);
  const duration = Number.isFinite(streamDuration) && streamDuration > 0 ? streamDuration : Number(data.format?.duration);
  const sampleRate = Number(stream.sample_rate), channels = Number(stream.channels);
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(sampleRate) || sampleRate < 1
    || !Number.isInteger(channels) || channels < 1) throw new Error('无法读取音频时长、采样率或声道数');
  return {duration, sampleRate, channels};
}

async function executeTranscode({input, workDir, taskId, parameters = {}}) {
  throwIfCancelled(taskId);
  if (!input?.path || input.collection || input.url) throw new Error('转码需要单个本地音视频文件');
  const value = audioParameters(parameters), root = path.resolve(workDir), source = path.resolve(input.path);
  if (!fs.statSync(source).isFile()) throw new Error('转码输入不是可读取的文件');
  fs.mkdirSync(root, {recursive: true});
  const token = randomUUID(), stage = path.join(root, `__transcode_${token}`);
  let output = path.join(root, `audio-transcoded.${value.outputFormat}`);
  if (output === source) output = path.join(root, `audio-transcoded-${token}.${value.outputFormat}`);
  const runner = processRunner(taskId), ffmpeg = config.tools.ffmpegPath || 'ffmpeg';
  let succeeded = false;
  const report = (stageName, processedSeconds, duration) => {
    const {progress, ...snapshot} = progressSnapshot(processedSeconds, duration);
    logger.progress('转码', progress, taskId, stageName, {...snapshot, stage: stageName, engine: 'ffmpeg'});
  };
  try {
    report('读取音频信息', null, null);
    const media = await probeAudio(runner, ffmpeg, source);
    runner.checkpoint();
    let inputArgs = ['-i', source];
    if (value.concurrency > 1) {
      fs.mkdirSync(stage);
      const segments = planAudioSegments(media.duration, media.sampleRate, value.segmentSeconds);
      const outputs = new Array(segments.length);
      let next = 0, completed = 0, failure;
      const reportPieces = () => logger.progress('转码', null, taskId, `已解码 ${completed}/${segments.length} 段`,
        {mode: 'stages', stage: '并发解码', engine: 'ffmpeg', completed, total: segments.length});
      reportPieces();
      const worker = async () => {
        while (!failure && next < segments.length) {
          const segment = segments[next++];
          try {
            runner.checkpoint();
            const file = `part-${String(segment.index).padStart(6, '0')}.wav`;
            const trim = `atrim=start_sample=${segment.cropStartSample}${segment.last ? '' : `:end_sample=${segment.cropEndSample}`},asetpts=PTS-STARTPTS`;
            await runner.run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
              '-ss', String(segment.seekSample / media.sampleRate), '-i', source, '-map', '0:a:0', '-vn', '-sn', '-dn',
              '-af', trim, '-ar', String(media.sampleRate), '-ac', String(media.channels), '-c:a', 'pcm_f32le', '-rf64', 'auto', path.join(stage, file)]);
            outputs[segment.index] = file;completed++;reportPieces();
          } catch (error) { failure ||= error;runner.abort(error); }
        }
      };
      await Promise.all(Array.from({length: Math.min(value.concurrency, segments.length)}, worker));
      if (failure) throw failure;
      runner.checkpoint();
      const list = path.join(stage, 'concat.txt');
      fs.writeFileSync(list, outputs.map(file => `file '${file}'`).join('\n') + '\n', 'utf8');
      inputArgs = ['-f', 'concat', '-safe', '1', '-i', list];
    }
    runner.checkpoint();
    const filters = buildAudioFilters(value);
    const codecs = value.outputFormat === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', `${value.bitrate}k`]
      : value.outputFormat === 'flac' ? ['-c:a', 'flac'] : ['-c:a', 'pcm_s16le', '-rf64', 'auto'];
    report('全场滤波与编码', 0, media.duration);
    await runner.run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-nostats', '-progress', 'pipe:1',
      ...inputArgs, '-map', '0:a:0', '-vn', '-sn', '-dn', ...(filters.length ? ['-af', filters.join(',')] : []),
      '-ar', String(value.sampleRate), '-ac', String(value.channels), ...codecs, output],
    {onProgress: ({processedSeconds}) => report('全场滤波与编码', processedSeconds, media.duration)});
    runner.checkpoint();
    if (!fs.statSync(output).isFile()) throw new Error('转码未产出有效音频文件');
    succeeded = true;
    logger.progress('转码', 100, taskId, '转码完成', {mode: 'percent', stage: '完成', engine: 'ffmpeg',
      processedSeconds: media.duration, totalSeconds: media.duration});
    return {path: output, type: 'audio', format: value.outputFormat, collection: false, outputPort: 'output'};
  } catch (error) { runner.abort(error); throw error; }
  finally {
    runner.close();
    if (path.dirname(stage) !== root || !/^__transcode_[a-f0-9-]{36}$/.test(path.basename(stage))) throw new Error('转码临时目录无效');
    fs.rmSync(stage, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
    if (!succeeded && output !== source) {
      try { fs.unlinkSync(output); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

module.exports = {executeTranscode, buildAudioFilters, planAudioSegments};
