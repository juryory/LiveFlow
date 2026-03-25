/**
 * 生成短视频打点
 * 分析字幕内容，生成适合制作短视频的时间点
 */

const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

/**
 * 生成短视频打点
 * @param {string} srtPath - 合并后的字幕文件路径
 * @param {string} outputPath - 输出文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 生成的打点文件路径
 */
const generateClips = async (srtPath, outputPath, taskId = null) => {
  logger.step('生成短视频打点', 'start', taskId);

  // 加载提示词
  const prompt = loadPrompt('短视频打点提示词');

  // 读取字幕内容
  const srtContent = fs.readFileSync(srtPath, 'utf8');

  logger.info(`读取字幕文件: ${srtPath}`, taskId);
  logger.info(`开始分析短视频打点...`, taskId);

  try {
    // 调用AI生成打点 (使用Model-A)
    const clips = await callAI(prompt, srtContent, aiConfig.modelA);

    // 确保输出目录存在
    ensureDir(path.dirname(outputPath));

    // 保存打点结果
    fs.writeFileSync(outputPath, clips, 'utf8');

    logger.step('生成短视频打点', 'complete', taskId);
    logger.success(`已保存: ${outputPath}`, taskId);

    return outputPath;
  } catch (err) {
    logger.step('生成短视频打点', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

/**
 * 解析打点结果，提取时间戳
 * @param {string} clipsContent - 打点内容
 * @returns {Array} 时间点列表
 */
const parseClips = (clipsContent) => {
  const lines = clipsContent.split('\n');
  const clips = [];

  for (const line of lines) {
    // 匹配时间格式 [hh:mm:ss] 或 hh:mm:ss
    const match = line.match(/\[?(\d{2}:\d{2}:\d{2})\]?\s*[-:]\s*(.+)/);
    if (match) {
      clips.push({
        time: match[1],
        description: match[2].trim()
      });
    }
  }

  return clips;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 12_gen_clips.js <字幕文件> <输出文件>');
    process.exit(1);
  }

  const srtPath = args[0];
  const outputPath = args[1];

  generateClips(srtPath, outputPath)
    .then(path => {
      console.log(`打点文件: ${path}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateClips,
  parseClips
};