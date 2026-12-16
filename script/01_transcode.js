const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const ffmpeg = require('fluent-ffmpeg');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir, getBaseName } = require('../utils/helpers');
const { timeToSeconds, createFfmpegProgressParser, progressSnapshot } = require('../app/canvas/media-progress');
const {SAMPLE_RATE, SEGMENT_SECONDS, planDfnSegments, dfnCompletionSnapshot, runDfnQueue, pcmWavSamples} = require('../app/canvas/dfn-progress');
const {throwIfCancelled, isCancellation} = require('../utils/cancellation');

const checkFfmpeg = () => {
  return new Promise((resolve, reject) => {
    const ffmpegBin = config.tools.ffmpegPath || 'ffmpeg';
    execFile(ffmpegBin, ['-version'], { timeout: 5000 }, (err) => {
      if (err) {
        reject(new Error(`ffmpeg 不可用，请检查路径配置: ${err.message}`));
        return;
      }
      resolve(true);
    });
  });
};

// 把模型路径转成能安全嵌入 ffmpeg 滤波器图的形式。
// ffmpeg 滤波器图里冒号是参数分隔符，Windows 盘符(C:)无法可靠转义，
// 因此改用相对于进程工作目录的正斜杠相对路径(不含冒号)。
// 若无法生成安全的相对路径(如模型在其他盘符)，返回 null，交由上层回退。
const toFilterModelPath = (absPath) => {
  try {
    let rel = path.relative(process.cwd(), path.resolve(absPath));
    rel = rel.split(path.sep).join('/');
    // 相对路径里若仍出现冒号，说明跨盘符无法安全嵌入
    if (!rel || rel.includes(':')) return null;
    return rel;
  } catch (_) {
    return null;
  }
};

// 转码阶段只做轻量、快速的处理（不降噪）：高通去低频轰鸣 -> 低通去高频嘶声 -> 响度归一化。
// 降噪已拆分为独立的 denoise_audio 步骤，与后续 AI 步骤并行执行，见 denoiseAudioFile。
const buildBaseFilters = () => {
  const audioCfg = config.audio || {};
  const highpass = Number.isFinite(audioCfg.highpass) ? audioCfg.highpass : 120;
  const lowpass = Number.isFinite(audioCfg.lowpass) ? audioCfg.lowpass : 13000;
  return [
    `highpass=f=${highpass}`,
    `lowpass=f=${lowpass}`,
    // loudnorm(EBU R128) 替代 dynaudnorm，避免安静段底噪被放大
    'loudnorm=I=-16:TP=-1.5:LRA=11'
  ];
};

const execFileAsync = (bin, args, label, opts = {}) => new Promise((resolve, reject) => {
  const { timeout = 600000, env, onProgress } = opts;
  const parser = onProgress ? createFfmpegProgressParser(onProgress) : null;
  const child = execFile(bin, args, {
    timeout,
    windowsHide: true,
    // DFN 把音频写到磁盘（-o 目录），这里只缓冲日志；配合 RUST_LOG=error 日志极小，128MB 是纯余量
    maxBuffer: 128 * 1024 * 1024,
    env: env || process.env
  }, (err, stdout, stderr) => {
    parser?.end();
    if (err) {
      const killedHint = err.killed ? '（进程被终止，可能超时）' : '';
      const tail = stderr ? ` | ${String(stderr).trim().slice(-400)}` : '';
      reject(new Error(`${label}失败${killedHint}: ${err.message}${tail}`));
      return;
    }
    resolve({ stdout, stderr });
  });
  if (parser) child.stdout.on('data', chunk => parser.write(chunk));
});

const probeDuration = async inputPath => {
  try {
    const duration = Number((await getMediaInfo(inputPath)).duration);
    return Number.isFinite(duration) && duration > 0 ? duration : null;
  } catch (_) { return null; }
};

const reportMediaProgress = (stepName, taskId, stage, engine, processedSeconds, totalSeconds) => {
  const {progress, ...snapshot} = progressSnapshot(processedSeconds, totalSeconds);
  logger.progress(stepName, progress, taskId, stage, {stage, engine, ...snapshot});
};

const ffmpegProgressOptions = (stepName, taskId, stage, engine, totalSeconds = null) => {
  reportMediaProgress(stepName, taskId, stage, engine, 0, totalSeconds);
  return {onProgress: ({processedSeconds}) => reportMediaProgress(stepName, taskId, stage, engine, processedSeconds, totalSeconds)};
};

const completeMediaProgress = (stepName, taskId, engine, totalSeconds) => {
  logger.progress(stepName, 100, taskId, '处理完成', {mode: 'percent', stage: '完成', engine,
    ...(Number.isFinite(totalSeconds) && totalSeconds > 0 ? {processedSeconds: totalSeconds, totalSeconds} : {})});
};

// 对单个分片跑 deep-filter，返回降噪后的 wav 路径。每片独立输出目录，避免依赖 DFN 的命名规则。
const runDfnOnChunk = async (bin, chunkPath, outRoot, index) => {
  const audioCfg = config.audio || {};
  const outDir = path.join(outRoot, String(index));
  ensureDir(outDir);

  // -D 补偿模型延迟以保持时间轴对齐；
  // RUST_LOG=error 抑制逐帧削波告警刷屏（否则 stderr 可能撑爆缓冲）；超时可配置，默认 40 分钟
  const dfnArgs = ['-o', outDir, '-D'];
  if (Number.isFinite(audioCfg.deepfilterAttenLimit) && audioCfg.deepfilterAttenLimit > 0) {
    dfnArgs.push('-a', String(audioCfg.deepfilterAttenLimit));
  }
  dfnArgs.push(chunkPath);

  const dfnTimeout = Number.isFinite(audioCfg.deepfilterTimeoutMs) && audioCfg.deepfilterTimeoutMs > 0
    ? audioCfg.deepfilterTimeoutMs
    : 2400000;
  await execFileAsync(bin, dfnArgs, `DeepFilterNet 降噪(分片${index + 1})`, {
    timeout: dfnTimeout,
    env: { ...process.env, RUST_LOG: 'error' }
  });

  const produced = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((f) => f.toLowerCase().endsWith('.wav'))
    : [];
  if (produced.length === 0) {
    throw new Error(`DeepFilterNet 分片${index + 1}未产生输出文件`);
  }
  return path.join(outDir, produced[0]);
};

// The official 0.5.6 CLI does not emit frame progress. Finish bounded audio
// pieces instead: measured retained samples drive the inference bar, while
// final encoding keeps its own FFmpeg timestamp progress. The two-second
// overlap is cropped in PCM before a single final MP3 encode.
const runDeepFilterDenoise = async (inputPath, outputPath, workDir, taskId) => {
  const audioCfg = config.audio || {}, bin = audioCfg.deepfilterBin;
  if (!bin) throw new Error('未配置 DeepFilterNet 可执行文件路径 (DEEPFILTER_BIN)');
  const duration = await probeDuration(inputPath);
  if (!duration) throw new Error('无法读取音频时长，无法规划 DeepFilterNet 分片');
  const segmentSeconds = audioCfg.deepfilterSegmentSeconds || SEGMENT_SECONDS;
  const segments = planDfnSegments(duration, segmentSeconds);
  const concurrency = Math.max(1, Math.min(4, audioCfg.deepfilterChunks || 2, segments.length));
  const highpass = Number.isFinite(audioCfg.highpass) ? audioCfg.highpass : 120;
  const lowpass = Number.isFinite(audioCfg.lowpass) ? audioCfg.lowpass : 13000;
  const ffmpegBin = config.tools.ffmpegPath || 'ffmpeg';
  const root = path.resolve(workDir), stage = path.join(root, `__dfn_${require('crypto').randomUUID()}`);
  const ready = path.join(stage, 'ready');
  ensureDir(ready);
  const completed = new Set(), active = new Map();
  const report = () => {
    const snapshot = dfnCompletionSnapshot(segments, completed);
    const counts = [...active.values()].reduce((result, value) => ({...result, [value]: (result[value] || 0) + 1}), {});
    const detail = `已完成 ${snapshot.completed}/${snapshot.total} 个片段；预处理 ${counts.prepare || 0}、模型推理 ${counts.infer || 0}、校验 ${counts.trim || 0}；按完成的音频统计，每片最多 ${segmentSeconds} 秒`;
    logger.progress('音频降噪', snapshot.progress, taskId, detail,
      {...snapshot, stage: 'DeepFilterNet 分片降噪', engine: 'deepfilter'});
  };
  const removeOwnStage = () => {
    if (path.dirname(stage) !== root || !/^__dfn_[a-f0-9-]{36}$/.test(path.basename(stage))) throw new Error('DeepFilterNet 临时路径无效');
    fs.rmSync(stage, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
  };
  try {
    throwIfCancelled(taskId);
    logger.info(`降噪: DeepFilterNet 按 ${segmentSeconds} 秒音频细分为 ${segments.length} 片，最多 ${concurrency} 片并发`, taskId);
    report();
    const results = await runDfnQueue(segments, concurrency, async segment => {
      const working = path.join(stage, `working-${segment.index}`);
      const input = path.join(working, 'input.wav');
      ensureDir(working);
      active.set(segment.index, 'prepare'); report();
      try {
        throwIfCancelled(taskId);
        const inputSamples = segment.inEndSample - segment.inStartSample + segment.padEndSamples;
        // Input seeking keeps decoding work bounded for very long MP3 sources.
        // atrim uses exact 48kHz sample counts after resampling; no giant filter
        // expression or hundreds of simultaneously open WAV files are needed.
        await execFileAsync(ffmpegBin, [
          '-y', '-nostats', '-ss', String(segment.inStartSample / SAMPLE_RATE), '-i', inputPath, '-vn', '-t', String(inputSamples / SAMPLE_RATE),
          '-af', `highpass=f=${highpass},volume=-3dB,aresample=${SAMPLE_RATE},apad=pad_len=${segment.padEndSamples},atrim=end_sample=${inputSamples},asetpts=PTS-STARTPTS`,
          '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', input
        ], 'DeepFilterNet 分片预处理');
        throwIfCancelled(taskId);
        active.set(segment.index, 'infer'); report();
        const denoised = await runDfnOnChunk(bin, input, working, segment.index);
        throwIfCancelled(taskId);
        active.set(segment.index, 'trim'); report();
        const output = path.join(ready, `segment-${String(segment.index).padStart(6, '0')}.wav`);
        await execFileAsync(ffmpegBin, [
          '-y', '-nostats', '-i', denoised, '-vn',
          '-af', `atrim=start_sample=${segment.cropStartSample}:end_sample=${segment.cropEndSample},asetpts=PTS-STARTPTS`,
          '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', output
        ], 'DeepFilterNet 分片裁剪');
        const expected = segment.endSample - segment.startSample;
        if (pcmWavSamples(output) !== expected) throw new Error(`DeepFilterNet 片段 ${segment.index + 1} 的采样长度不完整`);
        throwIfCancelled(taskId);
        completed.add(segment.index); active.delete(segment.index); report();
        return output;
      } finally {
        active.delete(segment.index);
        // Every worker owns one direct child. The queue waits for all workers
        // before its parent stage is removed, including on failure/cancel.
        if (path.dirname(working) !== stage || !/^working-\d+$/.test(path.basename(working))) throw new Error('DeepFilterNet 分片路径无效');
        fs.rmSync(working, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
      }
    }, () => throwIfCancelled(taskId));
    throwIfCancelled(taskId);
    const list = path.join(stage, 'concat.txt');
    fs.writeFileSync(list, results.map(file => `file 'ready/${path.basename(file)}'`).join('\n') + '\n', 'utf8');
    await execFileAsync(ffmpegBin, [
      '-y', '-nostats', '-progress', 'pipe:1', '-f', 'concat', '-safe', '1', '-i', list, '-vn',
      '-af', `lowpass=f=${lowpass},loudnorm=I=-16:TP=-1.5:LRA=11`,
      '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath
    ], 'DeepFilterNet 拼接编码', ffmpegProgressOptions('音频降噪', taskId, 'DeepFilterNet 拼接编码', 'deepfilter', duration));
    throwIfCancelled(taskId);
    logger.success('降噪: DeepFilterNet 处理完成', taskId);
    return outputPath;
  } finally {removeOwnStage();}
};

// 用单趟 ffmpeg 滤波器对已转码音频做降噪，输出 mp3。
const denoiseViaFfmpeg = (inputPath, outputPath, filterExpr, taskId, engine, duration) => {
  const ffmpegBin = config.tools.ffmpegPath || 'ffmpeg';
  return execFileAsync(ffmpegBin, [
    '-y', '-nostats', '-progress', 'pipe:1', '-i', inputPath, '-vn',
    '-af', filterExpr,
    '-ar', '48000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath
  ], 'ffmpeg 降噪', ffmpegProgressOptions('音频降噪', taskId, `${engine === 'rnnoise' ? 'RNNoise' : 'afftdn'} 降噪`, engine, duration));
};

// 对已转码的原声音频做降噪，输出到 outputPath。逐级降级：
// DeepFilterNet -> RNNoise(arnndn) -> afftdn 频域降噪 -> 不降噪。
// 返回 { ok, engine }；ok=false 表示所有引擎均失败、未产出降噪文件（不抛异常）。
const denoiseAudioFile = async (inputPath, outputPath, taskId = null) => {
  const audioCfg = config.audio || {};
  const workDir = path.dirname(path.resolve(outputPath));
  ensureDir(workDir);
  logger.progress('音频降噪', null, taskId, '正在探测音频时长', {mode: 'indeterminate', stage: '读取音频信息'});
  const duration = await probeDuration(inputPath);

  // 1) DeepFilterNet（仅当选择该引擎且配置了可执行文件）
  if (audioCfg.denoiseEngine === 'deepfilter' && audioCfg.deepfilterBin) {
    try {
      await runDeepFilterDenoise(inputPath, outputPath, workDir, taskId);
      completeMediaProgress('音频降噪', taskId, 'deepfilter', duration);
      return { ok: true, engine: 'deepfilter' };
    } catch (err) {
      if (isCancellation(err)) throw err;
      logger.warn(`降噪: DeepFilterNet 失败，降级到 RNNoise: ${err.message}`, taskId);
    }
  }

  // 2) RNNoise(arnndn)
  const modelPath = audioCfg.rnnoiseModelPath;
  const filterModelPath = modelPath && fs.existsSync(modelPath) ? toFilterModelPath(modelPath) : null;
  if (filterModelPath) {
    try {
      const mix = Number.isFinite(audioCfg.denoiseMix) ? audioCfg.denoiseMix : 0.85;
      // RNNoise 模型按 48kHz 标定，先重采样再降噪
      await denoiseViaFfmpeg(inputPath, outputPath, `aresample=48000,arnndn=m=${filterModelPath}:mix=${mix}`, taskId, 'rnnoise', duration);
      completeMediaProgress('音频降噪', taskId, 'rnnoise', duration);
      logger.success(`降噪: RNNoise(arnndn) 完成 (mix=${mix})`, taskId);
      return { ok: true, engine: 'rnnoise' };
    } catch (err) {
      logger.warn(`降噪: RNNoise 失败，降级到 afftdn: ${err.message}`, taskId);
    }
  } else {
    logger.warn('降噪: 未找到可用的 rnnoise 模型，降级到 afftdn', taskId);
  }

  // 3) afftdn 频域降噪兜底（不依赖任何模型文件）
  try {
    await denoiseViaFfmpeg(inputPath, outputPath, 'afftdn=nf=-25', taskId, 'afftdn', duration);
    completeMediaProgress('音频降噪', taskId, 'afftdn', duration);
    logger.success('降噪: afftdn 频域降噪完成（兜底）', taskId);
    return { ok: true, engine: 'afftdn' };
  } catch (err) {
    logger.warn(`降噪: afftdn 也失败，本次不产出降噪音频（原声不受影响）: ${err.message}`, taskId);
  }

  // 4) 全部失败：不降噪
  logger.progress('音频降噪', null, taskId, '所有降噪引擎均失败，未生成降噪音频', {mode: 'indeterminate', stage: '降噪失败'});
  return { ok: false, engine: null };
};

const transcode = async (inputPath, outputDir, taskId = null) => {
  const ffmpegPath = config.tools.ffmpegPath;
  if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
  logger.step('转码', 'start', taskId);
  logger.progress('转码', null, taskId, '正在准备输入素材', {mode: 'indeterminate', stage: '准备输入'});
  await checkFfmpeg();
  const resolvedInputPath = path.resolve(inputPath);
  const resolvedOutputDir = path.resolve(outputDir);
  ensureDir(resolvedOutputDir);
  const baseName = getBaseName(resolvedInputPath);
  let outputPath = path.join(resolvedOutputDir, `${baseName}.mp3`);
  // Running on an MP3 beside its source must never overwrite that source.
  if (path.resolve(outputPath) === resolvedInputPath) outputPath = path.join(resolvedOutputDir, `${baseName}-转码.mp3`);
  const sourceExt = path.extname(resolvedInputPath) || '.media';
  const safeInputPath = path.join(resolvedOutputDir, `__input_source-${require('crypto').randomUUID()}${sourceExt.toLowerCase()}`);
  try {
    // Link on the same filesystem: no 12 GB duplicate and no blocking copy.
    // Other volumes / filesystems fall back to a bounded asynchronous stream.
    try { await fs.promises.link(resolvedInputPath, safeInputPath); }
    catch (_) {
      const totalBytes = (await fs.promises.stat(resolvedInputPath)).size;
      let copied = 0, lastReported = 0;
      logger.progress('转码', totalBytes > 0 ? 0 : null, taskId, '正在复制输入素材', {mode: totalBytes > 0 ? 'percent' : 'indeterminate', stage: '复制素材'});
      const counter = new Transform({transform(chunk, encoding, callback) {
        copied += chunk.length;
        if (Date.now() - lastReported >= 300) {
          lastReported = Date.now();
          logger.progress('转码', totalBytes > 0 ? Math.min(99.9, copied / totalBytes * 100) : null, taskId,
            `复制素材：${Math.floor(copied / 1048576)} / ${Math.ceil(totalBytes / 1048576)} MB`,
            {mode: totalBytes > 0 ? 'percent' : 'indeterminate', stage: '复制素材', completed: copied, total: totalBytes});
        }
        callback(null, chunk);
      }});
      await pipeline(fs.createReadStream(resolvedInputPath), counter, fs.createWriteStream(safeInputPath, {flags: 'wx'}));
    }
    logger.info(`输入文件: ${resolvedInputPath}`, taskId);
    logger.info(`输出文件: ${outputPath}`, taskId);
    const duration = await probeDuration(resolvedInputPath);
    reportMediaProgress('转码', taskId, '转码', 'ffmpeg', 0, duration);
    await new Promise((resolve, reject) => {
      ffmpeg(safeInputPath)
        .noVideo()
        .audioCodec('libmp3lame')
        .audioFrequency(48000)
        .audioChannels(1)
        .audioBitrate(128)
        .audioFilters(buildBaseFilters())
        .on('start', commandLine => logger.debug(`ffmpeg命令: ${commandLine}`, taskId))
        .on('progress', progress => {
          // Fluent-ffmpeg's inferred percent can be inaccurate or hit 100 early.
          // Only measured timemark + probed duration drives the visible percent.
          reportMediaProgress('转码', taskId, '转码', 'ffmpeg', timeToSeconds(progress.timemark), duration);
        })
        .on('end', resolve)
        .on('error', reject)
        .save(outputPath);
    });
    completeMediaProgress('转码', taskId, 'ffmpeg', duration);
    logger.step('转码', 'complete', taskId);
    logger.success(`转码完成: ${outputPath}`, taskId);
    return outputPath;
  } catch (error) {
    logger.step('转码', 'fail', taskId);
    logger.error(`转码失败: ${error.message}`, taskId);
    throw error;
  } finally {
    try { await fs.promises.unlink(safeInputPath); }
    catch (error) { if (error.code !== 'ENOENT') logger.warn(`输入临时文件清理失败: ${error.message}`, taskId); }
  }
};
const getMediaInfo = (inputPath) => {
  const ffmpegPath = config.tools.ffmpegPath;
  if (ffmpegPath) {
    ffmpeg.setFfmpegPath(ffmpegPath);
    const ffprobePath = path.join(path.dirname(ffmpegPath), `ffprobe${path.extname(ffmpegPath)}`);
    if (fs.existsSync(ffprobePath)) {
      ffmpeg.setFfprobePath(ffprobePath);
    }
  }

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) {
        reject(err);
        return;
      }

      const audioStream = metadata.streams.find((stream) => stream.codec_type === 'audio');
      const videoStream = metadata.streams.find((stream) => stream.codec_type === 'video');

      resolve({
        duration: metadata.format.duration,
        format: metadata.format.format_name,
        audio: audioStream ? {
          codec: audioStream.codec_name,
          sampleRate: audioStream.sample_rate,
          channels: audioStream.channels
        } : null,
        video: videoStream ? {
          codec: videoStream.codec_name,
          width: videoStream.width,
          height: videoStream.height
        } : null
      });
    });
  });
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 01_transcode.js <媒体文件路径> [输出目录]');
    process.exit(1);
  }

  const inputPath = args[0];
  const outputDir = args[1] || path.dirname(inputPath);

  runCli(async () => {
    const filePath = await transcode(inputPath, outputDir);
    console.log(`输出文件: ${filePath}`);
  });
}

module.exports = {
  transcode,
  denoiseAudioFile,
  getMediaInfo,
  checkFfmpeg
};
