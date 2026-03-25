/**
 * 视频转音频脚本
 * 使用ffmpeg将视频转换为音频
 * 输出: 44.1KHz、单声道、128kbps MP3
 */

const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir, getExtension, getBaseName } = require('../utils/helpers');

/**
 * 检查ffmpeg是否可用
 */
const checkFfmpeg = () => {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(null, (err) => {
      if (err && err.message && err.message.includes('ffmpeg')) {
        reject(new Error('ffmpeg未安装或不在PATH中，请先安装ffmpeg'));
      } else {
        resolve(true);
      }
    });
  });
};

/**
 * 转换视频为音频
 * @param {string} inputPath - 输入视频文件路径
 * @param {string} outputDir - 输出目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 输出文件路径
 */
const transcode = (inputPath, outputDir, taskId = null) => {
  return new Promise(async (resolve, reject) => {
    try {
      await checkFfmpeg();
    } catch (err) {
      reject(err);
      return;
    }

    ensureDir(outputDir);

    const baseName = getBaseName(inputPath);
    const outputPath = path.join(outputDir, `${baseName}.mp3`);

    logger.step('转码', 'start', taskId);
    logger.info(`输入文件: ${inputPath}`, taskId);
    logger.info(`输出文件: ${outputPath}`, taskId);

    ffmpeg(inputPath)
      .audioCodec('libmp3lame')
      .audioFrequency(44100)
      .audioChannels(1)
      .audioBitrate(128)
      .audioFilters([
        'highpass=f=200',      // 高通滤波，去除低频噪音
        'lowpass=f=8000',     // 低通滤波，去除高频噪音
        'dynaudnorm'          // 动态音频标准化
      ])
      .on('start', (commandLine) => {
        logger.debug(`ffmpeg命令: ${commandLine}`, taskId);
      })
      .on('progress', (progress) => {
        if (progress.percent) {
          logger.debug(`转码进度: ${progress.percent.toFixed(1)}%`, taskId);
        }
      })
      .on('end', () => {
        logger.step('转码', 'complete', taskId);
        logger.success(`转码完成: ${outputPath}`, taskId);
        resolve(outputPath);
      })
      .on('error', (err) => {
        logger.step('转码', 'fail', taskId);
        logger.error(`转码失败: ${err.message}`, taskId);
        reject(err);
      })
      .save(outputPath);
  });
};

/**
 * 获取媒体文件信息
 */
const getMediaInfo = (inputPath) => {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) {
        reject(err);
      } else {
        const audioStream = metadata.streams.find(s => s.codec_type === 'audio');
        const videoStream = metadata.streams.find(s => s.codec_type === 'video');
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
      }
    });
  });
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 01_transcode.js <视频文件路径> [输出目录]');
    process.exit(1);
  }

  const inputPath = args[0];
  const outputDir = args[1] || path.dirname(inputPath);

  transcode(inputPath, outputDir)
    .then(outputPath => {
      console.log(`输出文件: ${outputPath}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  transcode,
  getMediaInfo,
  checkFfmpeg
};