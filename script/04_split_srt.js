/**
 * 拆分字幕
 * 将长字幕按时间拆分为多个片段
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { parseSrt, ensureDir, getBaseName } = require('../utils/helpers');

const secondsToSrtTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};

const formatTime = (seconds) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  return `[${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}]`;
};

const generateSrtContent = (subtitles) => {
  return subtitles.map((sub, index) => {
    return `${index + 1}\n${secondsToSrtTime(sub.startTime)} --> ${secondsToSrtTime(sub.endTime)}\n${sub.text}`;
  }).join('\n\n');
};

const generateTextContent = (subtitles) => {
  return subtitles.map((sub) => `${formatTime(sub.startTime)} ${sub.text}`).join('\n');
};

const splitSrt = (srtPath, outputDir, taskId = null) => {
  logger.step('拆分字幕', 'start', taskId);
  ensureDir(outputDir);

  const content = fs.readFileSync(srtPath, 'utf8');
  const subtitles = parseSrt(content);
  const videoName = getBaseName(srtPath);

  if (subtitles.length === 0) {
    logger.error('字幕文件为空', taskId);
    throw new Error('字幕文件为空');
  }

  const totalDuration = subtitles[subtitles.length - 1].endTime;
  const segmentMinutes = config.srtSplit.segmentMinutes;
  const overlapMinutes = config.srtSplit.overlapMinutes;
  const segmentSeconds = segmentMinutes * 60;
  const overlapSeconds = overlapMinutes * 60;

  logger.info(`字幕总时长: ${Math.floor(totalDuration / 60)}分${Math.floor(totalDuration % 60)}秒`, taskId);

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

  const outputFiles = [];

  segments.forEach((segment, index) => {
    const segmentSubtitles = subtitles.filter((sub) => {
      return sub.startTime >= segment.overlapStart && sub.startTime < segment.overlapEnd;
    });

    if (segmentSubtitles.length === 0) return;

    const partNumber = index + 1;
    const partBaseName = `${videoName}-part${partNumber}`;
    const srtFile = path.join(outputDir, `${partBaseName}.srt`);
    const textFile = path.join(outputDir, `${partBaseName}.txt`);

    fs.writeFileSync(srtFile, generateSrtContent(segmentSubtitles), 'utf8');
    fs.writeFileSync(textFile, generateTextContent(segmentSubtitles), 'utf8');

    outputFiles.push({
      index: partNumber,
      srt: srtFile,
      txt: textFile,
      startTime: segment.overlapStart,
      endTime: segment.overlapEnd
    });
  });

  const metadata = {
    baseName: videoName,
    totalDuration,
    segmentMinutes,
    overlapMinutes,
    segments: outputFiles.map((file) => ({
      index: file.index,
      srt: path.basename(file.srt),
      txt: path.basename(file.txt),
      startTime: file.startTime,
      endTime: file.endTime,
      startTimeStr: formatTime(file.startTime),
      endTimeStr: formatTime(file.endTime)
    }))
  };

  fs.writeFileSync(path.join(outputDir, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf8');

  logger.step('拆分字幕', 'complete', taskId);
  logger.success(`已拆分为 ${outputFiles.length} 个段落`, taskId);
  return outputFiles;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 04_split_srt.js <SRT文件路径> <输出目录>');
    process.exit(1);
  }

  splitSrt(args[0], args[1])
    .then((files) => {
      console.log(`已生成 ${files.length} 个段落`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  splitSrt,
  generateSrtContent,
  formatTime
};
