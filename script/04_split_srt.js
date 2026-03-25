/**
 * 拆分字幕
 * 将长字幕按时间拆分为多个段落
 * 每20分钟一段，前后保留1分钟冗余
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { parseSrt, ensureDir } = require('../utils/helpers');

/**
 * 拆分字幕文件
 * @param {string} srtPath - 输入SRT文件路径
 * @param {string} outputDir - 输出目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<Array>} 拆分后的文件路径列表
 */
const splitSrt = (srtPath, outputDir, taskId = null) => {
  logger.step('拆分字幕', 'start', taskId);

  ensureDir(outputDir);

  // 读取并解析SRT文件
  const content = fs.readFileSync(srtPath, 'utf8');
  const subtitles = parseSrt(content);

  if (subtitles.length === 0) {
    logger.error('字幕文件为空', taskId);
    throw new Error('字幕文件为空');
  }

  const totalDuration = subtitles[subtitles.length - 1].endTime;
  logger.info(`字幕总时长: ${Math.floor(totalDuration / 60)}分${Math.floor(totalDuration % 60)}秒`, taskId);

  // 获取拆分配置
  const segmentMinutes = config.srtSplit.segmentMinutes;
  const overlapMinutes = config.srtSplit.overlapMinutes;
  const segmentSeconds = segmentMinutes * 60;
  const overlapSeconds = overlapMinutes * 60;

  // 计算拆分点
  const segments = [];
  let startTime = 0;

  while (startTime < totalDuration) {
    const endTime = Math.min(startTime + segmentSeconds, totalDuration);
    segments.push({
      startTime,
      endTime,
      overlapStart: Math.max(0, startTime - overlapSeconds),
      overlapEnd: Math.min(endTime + overlapSeconds, totalDuration)
    });
    startTime = endTime;
  }

  logger.info(`将拆分为 ${segments.length} 个段落`, taskId);

  // 拆分字幕
  const outputFiles = [];

  segments.forEach((segment, index) => {
    const segmentSubtitles = subtitles.filter(sub =>
      sub.startTime >= segment.overlapStart && sub.startTime < segment.overlapEnd
    );

    if (segmentSubtitles.length === 0) return;

    // 调整时间偏移，使每段从0开始
    const adjustedSubtitles = segmentSubtitles.map((sub, idx) => ({
      index: idx + 1,
      startTime: sub.startTime - segment.overlapStart,
      endTime: sub.endTime - segment.overlapStart,
      text: sub.text
    }));

    // 生成SRT内容
    const srtContent = generateSrtContent(adjustedSubtitles);

    // 同时生成[hh:mm:ss]格式的文本
    const textContent = generateTextContent(adjustedSubtitles, segment.overlapStart);

    // 保存SRT文件
    const srtFile = path.join(outputDir, `segment_${String(index + 1).padStart(3, '0')}.srt`);
    fs.writeFileSync(srtFile, srtContent, 'utf8');

    // 保存文本文件
    const textFile = path.join(outputDir, `segment_${String(index + 1).padStart(3, '0')}.txt`);
    fs.writeFileSync(textFile, textContent, 'utf8');

    outputFiles.push({
      srt: srtFile,
      txt: textFile,
      startTime: segment.overlapStart,
      endTime: segment.overlapEnd
    });

    logger.debug(`段落 ${index + 1}: ${formatTime(segment.overlapStart)} - ${formatTime(segment.overlapEnd)}`, taskId);
  });

  // 保存元数据
  const metadata = {
    totalDuration,
    segmentMinutes,
    overlapMinutes,
    segments: outputFiles.map((f, i) => ({
      index: i + 1,
      srt: path.basename(f.srt),
      txt: path.basename(f.txt),
      startTime: f.startTime,
      endTime: f.endTime,
      startTimeStr: formatTime(f.startTime),
      endTimeStr: formatTime(f.endTime)
    }))
  };

  fs.writeFileSync(
    path.join(outputDir, 'metadata.json'),
    JSON.stringify(metadata, null, 2),
    'utf8'
  );

  logger.step('拆分字幕', 'complete', taskId);
  logger.success(`已拆分为 ${outputFiles.length} 个段落`, taskId);

  return outputFiles;
};

/**
 * 生成SRT格式内容
 */
const generateSrtContent = (subtitles) => {
  return subtitles.map(sub => {
    const startTime = secondsToSrtTime(sub.startTime);
    const endTime = secondsToSrtTime(sub.endTime);
    return `${sub.index}\n${startTime} --> ${endTime}\n${sub.text}`;
  }).join('\n\n');
};

/**
 * 秒转SRT时间格式
 */
const secondsToSrtTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};

/**
 * 生成文本格式内容 [hh:mm:ss] 文本
 */
const generateTextContent = (subtitles, timeOffset) => {
  return subtitles.map(sub => {
    const actualTime = sub.startTime + timeOffset;
    const timeStr = formatTime(actualTime);
    return `${timeStr} ${sub.text}`;
  }).join('\n');
};

/**
 * 格式化时间为 [hh:mm:ss]
 */
const formatTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  return `[${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}]`;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 04_split_srt.js <SRT文件路径> <输出目录>');
    process.exit(1);
  }

  const srtPath = args[0];
  const outputDir = args[1];

  splitSrt(srtPath, outputDir)
    .then(files => {
      console.log(`已生成 ${files.length} 个段落`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  splitSrt,
  generateSrtContent,
  formatTime
};