/**
 * 合并字幕
 * 将拆分后的字幕两两合并
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { parseSrt, ensureDir, generateSrt } = require('../utils/helpers');

/**
 * 合并拆分后的字幕
 * @param {string} inputDir - 输入目录（包含拆分后的字幕）
 * @param {string} outputDir - 输出目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<Array>} 合并后的文件路径列表
 */
const mergeSrt = (inputDir, outputDir, taskId = null) => {
  logger.step('合并字幕', 'start', taskId);

  ensureDir(outputDir);

  // 读取元数据
  const metadataPath = path.join(inputDir, 'metadata.json');
  if (!fs.existsSync(metadataPath)) {
    logger.error('找不到元数据文件', taskId);
    throw new Error('找不到元数据文件');
  }

  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  const segments = metadata.segments;

  if (segments.length === 0) {
    logger.error('没有可合并的字幕段落', taskId);
    throw new Error('没有可合并的字幕段落');
  }

  // 如果只有一个段落，直接复制
  if (segments.length === 1) {
    const srcPath = path.join(inputDir, segments[0].txt);
    const dstPath = path.join(outputDir, 'merged_001.txt');
    fs.copyFileSync(srcPath, dstPath);
    logger.info('只有一个段落，直接复制', taskId);
    return [dstPath];
  }

  // 两两合并
  const outputFiles = [];
  let mergeIndex = 1;

  for (let i = 0; i < segments.length; i += 2) {
    const seg1 = segments[i];
    const seg2 = i + 1 < segments.length ? segments[i + 1] : null;

    // 读取第一个段落
    const content1 = fs.readFileSync(path.join(inputDir, seg1.txt), 'utf8');
    let mergedContent = content1;

    // 如果有第二个段落，合并
    if (seg2) {
      const content2 = fs.readFileSync(path.join(inputDir, seg2.txt), 'utf8');
      mergedContent = content1 + '\n\n' + content2;
    }

    // 保存合并后的文件
    const outputFile = path.join(outputDir, `merged_${String(mergeIndex).padStart(3, '0')}.txt`);
    fs.writeFileSync(outputFile, mergedContent, 'utf8');
    outputFiles.push(outputFile);

    logger.debug(`合并段落 ${seg1.index}${seg2 ? ' + ' + seg2.index : ''} -> merged_${String(mergeIndex).padStart(3, '0')}.txt`, taskId);
    mergeIndex++;
  }

  logger.step('合并字幕', 'complete', taskId);
  logger.success(`已合并为 ${outputFiles.length} 个文件`, taskId);

  return outputFiles;
};

/**
 * 合并所有字幕为一个文件
 * @param {string} inputDir - 输入目录
 * @param {string} outputPath - 输出文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 合并后的文件路径
 */
const mergeAllSrt = (inputDir, outputPath, taskId = null) => {
  logger.step('合并全部字幕', 'start', taskId);

  // 读取元数据
  const metadataPath = path.join(inputDir, 'metadata.json');
  if (!fs.existsSync(metadataPath)) {
    logger.error('找不到元数据文件', taskId);
    throw new Error('找不到元数据文件');
  }

  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  const segments = metadata.segments;

  // 按顺序合并所有段落
  const allContent = segments.map(seg => {
    return fs.readFileSync(path.join(inputDir, seg.txt), 'utf8');
  }).join('\n\n');

  // 保存
  fs.writeFileSync(outputPath, allContent, 'utf8');

  logger.step('合并全部字幕', 'complete', taskId);
  logger.success(`已保存: ${outputPath}`, taskId);

  return outputPath;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 05_merge_srt.js <输入目录> <输出目录>');
    console.log('   或 node 05_merge_srt.js <输入目录> <输出文件> --all');
    process.exit(1);
  }

  const inputDir = args[0];
  const outputPath = args[1];

  if (args.includes('--all')) {
    mergeAllSrt(inputDir, outputPath)
      .then(path => {
        console.log(`合并文件: ${path}`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else {
    mergeSrt(inputDir, outputPath)
      .then(files => {
        console.log(`已生成 ${files.length} 个合并文件`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = {
  mergeSrt,
  mergeAllSrt
};