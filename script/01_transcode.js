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

// 构建音频滤波器链：高通去低频轰鸣 -> (降噪/放大可调顺序) -> 低通去高频嘶声
// options.denoise: true/false 为本次运行显式覆盖，undefined 表示沿用全局设置
// audioCfg.normalizeFirst: true 表示“先放大(响度归一化)再降噪”，默认 false（先降噪后放大，推荐）
const buildAudioFilters = (taskId = null, options = {}) => {
  const audioCfg = config.audio || {};
  const highpass = Number.isFinite(audioCfg.highpass) ? audioCfg.highpass : 120;
  const lowpass = Number.isFinite(audioCfg.lowpass) ? audioCfg.lowpass : 13000;
  const normalizeFirst = audioCfg.normalizeFirst === true;

  const denoiseOn = typeof options.denoise === 'boolean'
    ? options.denoise
    : (audioCfg.denoiseEnabled !== false);

  // 降噪子链（可能为空）
  const denoiseChain = [];
  if (denoiseOn) {
    const modelPath = audioCfg.rnnoiseModelPath;
    const filterModelPath = modelPath && fs.existsSync(modelPath) ? toFilterModelPath(modelPath) : null;
    if (filterModelPath) {
      const mix = Number.isFinite(audioCfg.denoiseMix) ? audioCfg.denoiseMix : 0.85;
      // RNNoise/arnndn 的模型是按 48kHz 标定的，必须先重采样到 48k 才能真正生效，
      // 否则频段分析错位、降噪几乎无效。输出也统一按 48kHz，避免再降回 44.1k 掉质量。
      denoiseChain.push('aresample=48000');
      // arnndn：基于 RNN 的神经网络降噪，mix 保留部分原声让人声更自然
      denoiseChain.push(`arnndn=m=${filterModelPath}:mix=${mix}`);
      logger.info(`降噪: arnndn 神经网络模型 (mix=${mix}, 48kHz)`, taskId);
    } else {
      // 找不到模型或路径不安全时退回频域降噪，保证仍有降噪效果
      denoiseChain.push('afftdn=nf=-25');
      logger.info('降噪: 未使用 rnnoise 模型，回退到 afftdn 频域降噪', taskId);
    }
  } else {
    logger.info('降噪: 本次已关闭，仅做高通/低通/响度归一化', taskId);
  }

  // loudnorm(EBU R128) 替代 dynaudnorm，避免安静段底噪被放大
  const loudnorm = 'loudnorm=I=-16:TP=-1.5:LRA=11';

  const filters = [`highpass=f=${highpass}`];
  if (normalizeFirst) {
    // 先放大再降噪：highpass -> loudnorm -> 降噪 -> lowpass
    filters.push(loudnorm, ...denoiseChain, `lowpass=f=${lowpass}`);
    logger.info('音频链顺序: 先放大(loudnorm)后降噪', taskId);
  } else {
    // 先降噪后放大（推荐）：highpass -> 降噪 -> lowpass -> loudnorm
    filters.push(...denoiseChain, `lowpass=f=${lowpass}`, loudnorm);
  }

  return filters;
};

const execFileAsync = (bin, args, label, timeout = 600000) => new Promise((resolve, reject) => {
  execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) {
      const tail = stderr ? ` | ${String(stderr).trim().slice(-400)}` : '';
      reject(new Error(`${label}失败: ${err.message}${tail}`));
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

    // 1) 提取 48kHz 单声道 wav（DFN 按 48k 训练），先做高通去低频轰鸣
    await execFileAsync(ffmpegBin, [
      '-y', '-i', inputPath, '-vn',
      '-af', `highpass=f=${highpass},aresample=48000`,
      '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', tmpIn
    ], 'DeepFilterNet 预处理');

    // 2) DeepFilterNet 降噪；-D 补偿模型延迟以保持时间轴对齐
    const dfnArgs = ['-o', outDir, '-D'];
    if (Number.isFinite(audioCfg.deepfilterAttenLimit) && audioCfg.deepfilterAttenLimit > 0) {
      dfnArgs.push('-a', String(audioCfg.deepfilterAttenLimit));
    }
    dfnArgs.push(tmpIn);
    await execFileAsync(bin, dfnArgs, 'DeepFilterNet 降噪');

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

const transcode = (inputPath, outputDir, taskId = null, options = {}) => {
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

    // 降噪引擎为 DeepFilterNet 且本次需要降噪时，优先走 DFN；失败则回退到内置降噪单趟流程
    const audioCfg = config.audio || {};
    const denoiseWanted = typeof options.denoise === 'boolean'
      ? options.denoise
      : (audioCfg.denoiseEnabled !== false);
    if (denoiseWanted && audioCfg.denoiseEngine === 'deepfilter' && audioCfg.deepfilterBin) {
      try {
        await runDeepFilterDenoise(safeInputPath, outputPath, resolvedOutputDir, taskId);
        if (fs.existsSync(safeInputPath)) {
          fs.unlinkSync(safeInputPath);
        }
        logger.step('转码', 'complete', taskId);
        logger.success(`转码完成: ${outputPath}`, taskId);
        resolve(outputPath);
        return;
      } catch (err) {
        logger.warn(`DeepFilterNet 降噪失败，回退到内置降噪: ${err.message}`, taskId);
      }
    }

    const audioFilters = buildAudioFilters(taskId, options);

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
  getMediaInfo,
  checkFfmpeg
};
