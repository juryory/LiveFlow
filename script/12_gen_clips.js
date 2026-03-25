const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const generateClips = async (srtPath, outputPath, taskId = null) => {
  logger.step('生成短视频打点', 'start', taskId);
  const prompt = loadPrompt('短视频打点提示词');
  const srtContent = fs.readFileSync(srtPath, 'utf8');

  logger.info(`读取字幕文件: ${srtPath}`, taskId);

  try {
    const clips = await callAI(prompt, srtContent, 'clips');
    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, clips, 'utf8');
    logger.step('生成短视频打点', 'complete', taskId);
    logger.success(`已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成短视频打点', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

const parseClips = (clipsContent) => {
  const lines = clipsContent.split('\n');
  const clips = [];

  for (const line of lines) {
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

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 12_gen_clips.js <字幕文件> <输出文件>');
    process.exit(1);
  }

  generateClips(args[0], args[1])
    .then((filePath) => {
      console.log(`打点文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateClips,
  parseClips
};
