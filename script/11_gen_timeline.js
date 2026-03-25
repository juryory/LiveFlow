const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const generateTimeline = async (srtPath, outputPath, taskId = null) => {
  logger.step('生成时间轴', 'start', taskId);
  const prompt = loadPrompt('时间轴提示词');
  const srtContent = fs.readFileSync(srtPath, 'utf8');

  logger.info(`读取字幕文件: ${srtPath}`, taskId);

  try {
    const timeline = await callAI(prompt, srtContent, 'timeline');
    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, timeline, 'utf8');
    logger.step('生成时间轴', 'complete', taskId);
    logger.success(`已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成时间轴', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 11_gen_timeline.js <字幕文件> <输出文件>');
    process.exit(1);
  }

  generateTimeline(args[0], args[1])
    .then((filePath) => {
      console.log(`时间轴文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateTimeline
};
