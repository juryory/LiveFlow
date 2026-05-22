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

    ffmpeg(safeInputPath)
      .noVideo()
      .audioCodec('libmp3lame')
      .audioFrequency(44100)
      .audioChannels(1)
      .audioBitrate(128)
      .audioFilters([
        'highpass=f=200',
        'lowpass=f=8000',
        'dynaudnorm'
      ])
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
