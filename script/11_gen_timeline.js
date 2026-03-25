/**
 * 生成时间轴
 * 基于字幕内容生成时间轴摘要
 */

const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

/**
 * 生成时间轴
 * @param {string} srtPath - 合并后的字幕文件路径
 * @param {string} outputPath - 输出文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 生成的时间轴路径
 */
const generateTimeline = async (srtPath, outputPath, taskId = null) => {
  logger.step('生成时间轴', 'start', taskId);

  // 加载提示词
  const prompt = loadPrompt('时间轴提示词');

  // 读取字幕内容
  const srtContent = fs.readFileSync(srtPath, 'utf8');

  logger.info(`读取字幕文件: ${srtPath}`, taskId);
  logger.info(`开始生成时间轴...`, taskId);

  try {
    // 调用AI生成时间轴 (使用Model-A)
    const timeline = await callAI(prompt, srtContent, aiConfig.modelA);

    // 确保输出目录存在
    ensureDir(path.dirname(outputPath));

    // 保存时间轴
    fs.writeFileSync(outputPath, timeline, 'utf8');

    logger.step('生成时间轴', 'complete', taskId);
    logger.success(`已保存: ${outputPath}`, taskId);

    return outputPath;
  } catch (err) {
    logger.step('生成时间轴', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 11_gen_timeline.js <字幕文件> <输出文件>');
    process.exit(1);
  }

  const srtPath = args[0];
  const outputPath = args[1];

  generateTimeline(srtPath, outputPath)
    .then(path => {
      console.log(`时间轴文件: ${path}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateTimeline
};