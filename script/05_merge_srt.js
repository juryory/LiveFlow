/**
 * Merge subtitle artifacts for downstream steps.
 * Keep one output file per split segment so the configured segment length
 * remains consistent across later summary/timeline stages.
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

const mergeSrt = (inputDir, outputDir, taskId = null) => {
  logger.step('合并字幕', 'start', taskId);
  ensureDir(outputDir);

  const metadata = readMetadata(inputDir, taskId);
  const segments = metadata.segments || [];
  const baseName = metadata.baseName || 'video';

  if (segments.length === 0) {
    logger.error('没有可合并的字幕段落', taskId);
    throw new Error('没有可合并的字幕段落');
  }

  const outputFiles = [];

  for (const segment of segments) {
    const partLabel = `part${segment.index}`;
    const segmentTxtPath = path.join(inputDir, segment.txt);
    const segmentSrtPath = path.join(inputDir, segment.srt);

    const textContent = fs.readFileSync(segmentTxtPath, 'utf8');
    const srtSubtitles = parseSrt(fs.readFileSync(segmentSrtPath, 'utf8'));

    const mergedSrtPath = path.join(outputDir, `${baseName}-${partLabel}.srt`);
    const mergedTxtPath = path.join(outputDir, `${baseName}-${partLabel}.txt`);

    fs.writeFileSync(mergedSrtPath, generateSrt(srtSubtitles), 'utf8');
    fs.writeFileSync(mergedTxtPath, textContent, 'utf8');

    outputFiles.push(mergedTxtPath);
    logger.debug(`处理段落 ${partLabel}`, taskId);
  }

  logger.step('合并字幕', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 个字幕文件`, taskId);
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
        console.log(`已生成 ${files.length} 个合并文件`);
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
