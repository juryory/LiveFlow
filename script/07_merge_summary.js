/**
 * 合并分段总结
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const mergeSummary = (inputDir, outputPath, taskId = null) => {
  logger.step('合并总结', 'start', taskId);

  const files = fs.readdirSync(inputDir)
    .filter((file) => file.endsWith('.md'))
    .sort();

  if (files.length === 0) {
    logger.error('找不到分段总结文件', taskId);
    throw new Error('找不到分段总结文件');
  }

  logger.info(`找到 ${files.length} 个总结文件`, taskId);

  const mergedContent = files.map((file, index) => {
    const content = fs.readFileSync(path.join(inputDir, file), 'utf8');
    return `## 第${index + 1}部分\n\n${content}`;
  }).join('\n\n---\n\n');

  const finalContent = `# 完整总结\n\n${mergedContent}`;

  ensureDir(path.dirname(outputPath));
  fs.writeFileSync(outputPath, finalContent, 'utf8');

  logger.step('合并总结', 'complete', taskId);
  logger.success(`已保存: ${outputPath}`, taskId);
  return outputPath;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 07_merge_summary.js <输入目录> <输出文件>');
    process.exit(1);
  }

  const inputDir = args[0];
  const outputPath = args[1];

  Promise.resolve(mergeSummary(inputDir, outputPath))
    .then((filePath) => {
      console.log(`合并文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  mergeSummary
};
