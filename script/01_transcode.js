const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir, getBaseName } = require('../utils/helpers');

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
  const { timeout = 600000, env } = opts;
  execFile(bin, args, {
    timeout,
    // DFN 把音频写到磁盘（-o 目录），这里只缓冲日志；配合 RUST_LOG=error 日志极小，128MB 是纯余量
    maxBuffer: 128 * 1024 * 1024,
    env: env || process.env
  }, (err, stdout, stderr) => {
    if (err) {
      const killedHint = err.killed ? '（进程被终止，可能超时）' : '';
      const tail = stderr ? ` | ${String(stderr).trim().slice(-400)}` : '';
      reject(new Error(`${label}失败${killedHint}: ${err.message}${tail}`));
      return;
    }
    resolve({ stdout, stderr });
  });
});

// 用 DeepFilterNet 命令行做降噪（两趟 ffmpeg + 一次 DFN）。任一环节失败即抛错，由上层回退到内置降噪。
// 流程：ffmpeg 提取 48k 单声道 wav(含高通) -> deep-filter 降噪 -> ffmpeg 低通+响度归一化编码为 mp3
const runDeepFilterDenoise = async (inputPath, outputPath, workDir, taskId) => {
  const audioCfg = config.audio || {};
  const bin = audioCfg.deepfilterBin;
  if (!bin) {
    throw new Error('未配置 DeepFilterNet 可执行文件路径 (DEEPFILTER_BIN)');
  }

  const ffmpegBin = config.tools.ffmpegPath || 'ffmpeg';
  const highpass = Number.isFinite(audioCfg.highpass) ? audioCfg.highpass : 120;
  const lowpass = Number.isFinite(audioCfg.lowpass) ? audioCfg.lowpass : 13000;
  const tmpIn = path.join(workDir, '__dfn_in.wav');
  const outDir = path.join(workDir, '__dfn_out');

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.rmSync(tmpIn, { force: true });
  ensureDir(outDir);

  try {
    logger.info('降噪: 使用 DeepFilterNet (外部命令行模型)', taskId);

    // 1) 提取 48kHz 单声道 wav（DFN 按 48k 训练），先做高通去低频轰鸣；
    //    降 3dB 留出余量，避免 DFN 输出削波（clipping），后续 loudnorm 会补回响度
    await execFileAsync(ffmpegBin, [
      '-y', '-i', inputPath, '-vn',
      '-af', `highpass=f=${highpass},volume=-3dB,aresample=48000`,
      '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', tmpIn
    ], 'DeepFilterNet 预处理');

    // 2) DeepFilterNet 降噪；-D 补偿模型延迟以保持时间轴对齐。
    //    RUST_LOG=error 抑制逐帧削波告警刷屏（否则 stderr 可能撑爆缓冲）；超时可配置，默认 30 分钟
    const dfnArgs = ['-o', outDir, '-D'];
    if (Number.isFinite(audioCfg.deepfilterAttenLimit) && audioCfg.deepfilterAttenLimit > 0) {
      dfnArgs.push('-a', String(audioCfg.deepfilterAttenLimit));
    }
    dfnArgs.push(tmpIn);
    const dfnTimeout = Number.isFinite(audioCfg.deepfilterTimeoutMs) && audioCfg.deepfilterTimeoutMs > 0
      ? audioCfg.deepfilterTimeoutMs
      : 2400000;
    await execFileAsync(bin, dfnArgs, 'DeepFilterNet 降噪', {
      timeout: dfnTimeout,
      env: { ...process.env, RUST_LOG: 'error' }
    });

    // 3) 取 DFN 输出的 wav
    const produced = fs.existsSync(outDir)
      ? fs.readdirSync(outDir).filter((f) => f.toLowerCase().endsWith('.wav'))
      : [];
    if (produced.length === 0) {
      throw new Error('DeepFilterNet 未产生输出文件');
    }
    const denoisedWav = path.join(outDir, produced[0]);

    // 4) 低通 + 响度归一化，编码为最终 mp3
    await execFileAsync(ffmpegBin, [
      '-y', '-i', denoisedWav, '-vn',
      '-af', `lowpass=f=${lowpass},loudnorm=I=-16:TP=-1.5:LRA=11`,
      '-ar', '48000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath
    ], 'DeepFilterNet 编码输出');

    logger.success('降噪: DeepFilterNet 处理完成', taskId);
    return outputPath;
  } finally {
    fs.rmSync(tmpIn, { force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
};

// 用单趟 ffmpeg 滤波器对已转码音频做降噪，输出 mp3。
const denoiseViaFfmpeg = (inputPath, outputPath, filterExpr) => {
  const ffmpegBin = config.tools.ffmpegPath || 'ffmpeg';
  return execFileAsync(ffmpegBin, [
    '-y', '-i', inputPath, '-vn',
    '-af', filterExpr,
    '-ar', '48000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath
  ], 'ffmpeg 降噪');
};

// 对已转码的原声音频做降噪，输出到 outputPath。逐级降级：
// DeepFilterNet -> RNNoise(arnndn) -> afftdn 频域降噪 -> 不降噪。
// 返回 { ok, engine }；ok=false 表示所有引擎均失败、未产出降噪文件（不抛异常）。
const denoiseAudioFile = async (inputPath, outputPath, taskId = null) => {
  const audioCfg = config.audio || {};
  const workDir = path.dirname(path.resolve(outputPath));

  // 1) DeepFilterNet（仅当选择该引擎且配置了可执行文件）
  if (audioCfg.denoiseEngine === 'deepfilter' && audioCfg.deepfilterBin) {
    try {
      await runDeepFilterDenoise(inputPath, outputPath, workDir, taskId);
      return { ok: true, engine: 'deepfilter' };
    } catch (err) {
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
      await denoiseViaFfmpeg(inputPath, outputPath, `aresample=48000,arnndn=m=${filterModelPath}:mix=${mix}`);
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
    await denoiseViaFfmpeg(inputPath, outputPath, 'afftdn=nf=-25');
    logger.success('降噪: afftdn 频域降噪完成（兜底）', taskId);
    return { ok: true, engine: 'afftdn' };
  } catch (err) {
    logger.warn(`降噪: afftdn 也失败，本次不产出降噪音频（原声不受影响）: ${err.message}`, taskId);
  }

  // 4) 全部失败：不降噪
  return { ok: false, engine: null };
};

const transcode = (inputPath, outputDir, taskId = null) => {
  return new Promise(async (resolve, reject) => {
    const ffmpegPath = config.tools.ffmpegPath;
    if (ffmpegPath) {
      ffmpeg.setFfmpegPath(ffmpegPath);
    }

    try {
      await checkFfmpeg();
    } catch (err) {
      reject(err);
      return;
    }

    const resolvedInputPath = path.resolve(inputPath);
    const resolvedOutputDir = path.resolve(outputDir);
    ensureDir(resolvedOutputDir);

    const baseName = getBaseName(resolvedInputPath);
    const outputPath = path.join(resolvedOutputDir, `${baseName}.mp3`);
    const sourceExt = path.extname(resolvedInputPath) || '.media';
    const safeInputPath = path.join(resolvedOutputDir, `__input_source${sourceExt.toLowerCase()}`);

    fs.copyFileSync(resolvedInputPath, safeInputPath);

    logger.step('转码', 'start', taskId);
    logger.info(`输入文件: ${resolvedInputPath}`, taskId);
    logger.info(`输出文件: ${outputPath}`, taskId);

    let totalDuration = 0;
    try {
      const info = await getMediaInfo(resolvedInputPath);
      totalDuration = Number(info.duration) || 0;
    } catch (_) { /* ignore — progress will just not be reported */ }

    const audioFilters = buildBaseFilters();

    ffmpeg(safeInputPath)
      .noVideo()
      .audioCodec('libmp3lame')
      .audioFrequency(48000)
      .audioChannels(1)
      .audioBitrate(128)
      .audioFilters(audioFilters)
      .on('start', (commandLine) => {
        logger.debug(`ffmpeg命令: ${commandLine}`, taskId);
      })
      .on('progress', (progress) => {
        const rawPercent = Number(progress.percent);
        let percent;
        if (Number.isFinite(rawPercent) && rawPercent >= 0) {
          percent = rawPercent;
        } else if (totalDuration > 0 && progress.timemark) {
          const parts = progress.timemark.split(':');
          if (parts.length === 3) {
            const elapsed = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
            if (Number.isFinite(elapsed)) {
              percent = (elapsed / totalDuration) * 100;
            }
          }
        }
        if (percent != null) {
          const clamped = Math.max(0, Math.min(100, percent));
          logger.progress('转码', clamped, taskId, `转码进度 ${clamped.toFixed(1)}%`);
        }
      })
      .on('end', () => {
        if (fs.existsSync(safeInputPath)) {
          fs.unlinkSync(safeInputPath);
        }
        logger.step('转码', 'complete', taskId);
        logger.success(`转码完成: ${outputPath}`, taskId);
        resolve(outputPath);
      })
      .on('error', (err) => {
        if (fs.existsSync(safeInputPath)) {
          fs.unlinkSync(safeInputPath);
        }
        logger.step('转码', 'fail', taskId);
        logger.error(`转码失败: ${err.message}`, taskId);
        reject(err);
      })
      .save(outputPath);
  });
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
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 01_transcode.js <媒体文件路径> [输出目录]');
    process.exit(1);
  }

  const inputPath = args[0];
  const outputDir = args[1] || path.dirname(inputPath);

  transcode(inputPath, outputDir)
    .then((filePath) => {
      console.log(`输出文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  transcode,
  denoiseAudioFile,
  getMediaInfo,
  checkFfmpeg
};
