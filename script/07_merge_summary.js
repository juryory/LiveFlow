/**
 * 合并分段总结
 * 将所有分段总结合并为一个文件
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

/**
 * 合并分段总结
 * @param {string} inputDir - 输入目录（包含分段总结文件）
 * @param {string} outputPath - 输出文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 合并后的文件路径
 */
const mergeSummary = (inputDir, outputPath, taskId = null) => {
  logger.step('合并总结', 'start', taskId);

  // 获取所有总结文件
  const files = fs.readdirSync(inputDir)
    .filter(f => f.startsWith('summary_') && f.endsWith('.md'))
    .sort();

  if (files.length === 0) {
    logger.error('找不到分段总结文件', taskId);
    throw new Error('找不到分段总结文件');
  }

  logger.info(`找到 ${files.length} 个总结文件`, taskId);

  // 合并所有总结
  const mergedContent = files.map((file, index) => {
    const content = fs.readFileSync(path.join(inputDir, file), 'utf8');
    return `## 第${index + 1}部分\n\n${content}`;
  }).join('\n\n---\n\n');

  // 添加标题
  const finalContent = `# 完整总结\n\n${mergedContent}`;

  // 确保输出目录存在
  ensureDir(path.dirname(outputPath));

  // 保存文件
  fs.writeFileSync(outputPath, finalContent, 'utf8');

  logger.step('合并总结', 'complete', taskId);
  logger.success(`已保存: ${outputPath}`, taskId);

  return outputPath;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 07_merge_summary.js <输入目录> <输出文件>');
    process.exit(1);
  }

  const inputDir = args[0];
  const outputPath = args[1];

  mergeSummary(inputDir, outputPath)
    .then(path => {
      console.log(`合并文件: ${path}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  mergeSummary
};