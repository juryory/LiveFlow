/**
 * 将拆分字幕两两合并（按 PRD 第二章第 2 步）：
 *   part1 + part2 → part1+2
 *   part3 + part4 → part3+4
 *   ...
 * 奇数尾段保持单独：part{N}
 *
 * 合并时按时间戳去重，消除 split 步骤引入的 overlap 冗余。
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { parseSrt, ensureDir, generateSrt } = require('../utils/helpers');

const readMetadata = (inputDir, taskId = null) => {
  const metadataPath = path.join(inputDir, 'metadata.json');
  if (!fs.existsSync(metadataPath)) {
    logger.error('找不到元数据文件', taskId);
    throw new Error('找不到元数据文件');
  }

  return JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
};

const parseTextLine = (line) => {
  const match = line.match(/^\[(\d{2}):(\d{2}):(\d{2})\]\s*(.*)$/);
  if (!match) return null;
  const [, hh, mm, ss, text] = match;
  return {
    seconds: Number(hh) * 3600 + Number(mm) * 60 + Number(ss),
    raw: line
  };
};

const dedupeTextLines = (lines) => {
  const seen = new Set();
  const result = [];
  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
};

const dedupeSubtitles = (subtitles) => {
  const seen = new Set();
  const result = [];
  for (const sub of subtitles) {
    const key = `${sub.startTime}|${sub.endTime}|${sub.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(sub);
  }
  result.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  return result;
};

const buildPairs = (segments) => {
  const pairs = [];
  for (let i = 0; i < segments.length; i += 2) {
    const left = segments[i];
    const right = segments[i + 1] || null;
    const label = right ? `part${left.index}+${right.index}` : `part${left.index}`;
    pairs.push({ label, members: right ? [left, right] : [left] });
  }
  return pairs;
};

const mergeSrt = (inputDir, outputDir, taskId = null) => {
  logger.step('两两合并字幕', 'start', taskId);
  ensureDir(outputDir);

  const metadata = readMetadata(inputDir, taskId);
  const segments = metadata.segments || [];
  const baseName = metadata.baseName || 'video';

  if (segments.length === 0) {
    logger.error('没有可合并的字幕段落', taskId);
    throw new Error('没有可合并的字幕段落');
  }

  const pairs = buildPairs(segments);
  const mergedMeta = [];
  const outputFiles = [];

  for (const pair of pairs) {
    const mergedSrtPath = path.join(outputDir, `${baseName}-${pair.label}.srt`);
    const mergedTxtPath = path.join(outputDir, `${baseName}-${pair.label}.txt`);

    const combinedSubtitles = [];
    const combinedTextLines = [];
    let startTime = Infinity;
    let endTime = -Infinity;

    for (const segment of pair.members) {
      const segmentSrtPath = path.join(inputDir, segment.srt);
      const segmentTxtPath = path.join(inputDir, segment.txt);

      const srtContent = fs.readFileSync(segmentSrtPath, 'utf8');
      const txtContent = fs.readFileSync(segmentTxtPath, 'utf8');

      combinedSubtitles.push(...parseSrt(srtContent));
      combinedTextLines.push(...txtContent.split(/\r?\n/));

      startTime = Math.min(startTime, segment.startTime);
      endTime = Math.max(endTime, segment.endTime);
    }

    const dedupedSubs = dedupeSubtitles(combinedSubtitles);
    const dedupedLines = dedupeTextLines(combinedTextLines)
      .map((line) => ({ line, seconds: parseTextLine(line)?.seconds ?? 0 }))
      .sort((a, b) => a.seconds - b.seconds)
      .map((item) => item.line);

    fs.writeFileSync(mergedSrtPath, generateSrt(dedupedSubs), 'utf8');
    fs.writeFileSync(mergedTxtPath, dedupedLines.join('\n') + '\n', 'utf8');

    mergedMeta.push({
      label: pair.label,
      members: pair.members.map((m) => m.index),
      srt: path.basename(mergedSrtPath),
      txt: path.basename(mergedTxtPath),
      startTime,
      endTime
    });

    outputFiles.push(mergedTxtPath);
    logger.debug(`合并 ${pair.label} -> ${outputFiles.length} 文件`, taskId);
  }

  fs.writeFileSync(
    path.join(outputDir, 'metadata.json'),
    JSON.stringify({ baseName, pairs: mergedMeta }, null, 2),
    'utf8'
  );

  logger.step('两两合并字幕', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 份两两合并字幕`, taskId);
  return outputFiles;
};

const mergeAllSrt = (inputDir, outputPath, taskId = null) => {
  logger.step('合并全部字幕', 'start', taskId);

  const metadata = readMetadata(inputDir, taskId);
  const segments = metadata.segments || [];

  const allContent = segments
    .map((segment) => fs.readFileSync(path.join(inputDir, segment.txt), 'utf8'))
    .join('\n\n');

  fs.writeFileSync(outputPath, allContent, 'utf8');

  logger.step('合并全部字幕', 'complete', taskId);
  logger.success(`已保存: ${outputPath}`, taskId);
  return outputPath;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 05_merge_srt.js <输入目录> <输出目录>');
    console.log('   或: node 05_merge_srt.js <输入目录> <输出文件> --all');
    process.exit(1);
  }

  const inputDir = args[0];
  const outputPath = args[1];

  if (args.includes('--all')) {
    Promise.resolve(mergeAllSrt(inputDir, outputPath))
      .then((filePath) => {
        console.log(`合并文件: ${filePath}`);
        process.exit(0);
      })
      .catch((err) => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else {
    Promise.resolve(mergeSrt(inputDir, outputPath))
      .then((files) => {
        console.log(`已生成 ${files.length} 份合并字幕`);
        process.exit(0);
      })
      .catch((err) => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = {
  mergeSrt,
  mergeAllSrt
};
