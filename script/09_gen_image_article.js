/**
 * 生成生图文章
 * 基于分段总结生成适合配图的文案
 */

const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

/**
 * 生成生图文章
 * @param {string} summaryPath - 分段总结文件路径
 * @param {string} outputPath - 输出文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 生成的文章路径
 */
const generateImageArticle = async (summaryPath, outputPath, taskId = null) => {
  logger.step('生成生图文章', 'start', taskId);

  // 加载提示词
  const prompt = loadPrompt('生图文章提示词');

  // 读取总结内容
  const summary = fs.readFileSync(summaryPath, 'utf8');

  logger.info(`读取总结文件: ${summaryPath}`, taskId);
  logger.info(`开始生成生图文案...`, taskId);

  try {
    // 调用AI生成生图文章 (使用Model-B)
    const article = await callAI(prompt, summary, aiConfig.modelB);

    // 确保输出目录存在
    ensureDir(path.dirname(outputPath));

    // 保存文章
    fs.writeFileSync(outputPath, article, 'utf8');

    logger.step('生成生图文章', 'complete', taskId);
    logger.success(`已保存: ${outputPath}`, taskId);

    return outputPath;
  } catch (err) {
    logger.step('生成生图文章', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 09_gen_image_article.js <总结文件> <输出文件>');
    process.exit(1);
  }

  const summaryPath = args[0];
  const outputPath = args[1];

  generateImageArticle(summaryPath, outputPath)
    .then(path => {
      console.log(`生图文章文件: ${path}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateImageArticle
};