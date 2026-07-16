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

// 构建音频滤波器链：高通去低频轰鸣 -> 神经网络降噪 -> 低通去高频嘶声 -> 响度归一化
// options.denoise: true/false 为本次运行显式覆盖，undefined 表示沿用全局设置
const buildAudioFilters = (taskId = null, options = {}) => {
  const audioCfg = config.audio || {};
  const highpass = Number.isFinite(audioCfg.highpass) ? audioCfg.highpass : 120;
  const lowpass = Number.isFinite(audioCfg.lowpass) ? audioCfg.lowpass : 13000;

  const denoiseOn = typeof options.denoise === 'boolean'
    ? options.denoise
    : (audioCfg.denoiseEnabled !== false);

  const filters = [`highpass=f=${highpass}`];

  if (denoiseOn) {
    const modelPath = audioCfg.rnnoiseModelPath;
    const filterModelPath = modelPath && fs.existsSync(modelPath) ? toFilterModelPath(modelPath) : null;
    if (filterModelPath) {
      const mix = Number.isFinite(audioCfg.denoiseMix) ? audioCfg.denoiseMix : 0.85;
      // RNNoise/arnndn 的模型是按 48kHz 标定的，必须先重采样到 48k 才能真正生效，
      // 否则频段分析错位、降噪几乎无效。输出也统一按 48kHz，避免再降回 44.1k 掉质量。
      filters.push('aresample=48000');
      // arnndn：基于 RNN 的神经网络降噪，mix 保留部分原声让人声更自然
      filters.push(`arnndn=m=${filterModelPath}:mix=${mix}`);
      logger.info(`降噪: arnndn 神经网络模型 (mix=${mix}, 48kHz)`, taskId);
    } else {
      // 找不到模型或路径不安全时退回频域降噪，保证仍有降噪效果
      filters.push('afftdn=nf=-25');
      logger.info('降噪: 未使用 rnnoise 模型，回退到 afftdn 频域降噪', taskId);
    }
  } else {
    logger.info('降噪: 本次已关闭，仅做高通/低通/响度归一化', taskId);
  }

  filters.push(`lowpass=f=${lowpass}`);
  // loudnorm(EBU R128) 替代 dynaudnorm，避免安静段底噪被放大
  filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');

  return filters;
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
