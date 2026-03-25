const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const generateImageArticle = async (summaryPath, outputPath, taskId = null) => {
  logger.step('生成生图文章', 'start', taskId);

  const prompt = loadPrompt('生图文章提示词');
  const summary = fs.readFileSync(summaryPath, 'utf8');

  logger.info(`读取总结文件: ${summaryPath}`, taskId);
  logger.info(`生图文章输入长度: ${summary.length} 字符`, taskId);

  try {
    const article = await callAI(prompt, summary, 'imageArticle', {
      streamToConsole: true,
      streamLabel: '生图文章流式输出',
      taskId
    });

    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, article, 'utf8');
    logger.step('生成生图文章', 'complete', taskId);
    logger.success(`已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成生图文章', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 09_gen_image_article.js <总结文件> <输出文件>');
    process.exit(1);
  }

  generateImageArticle(args[0], args[1])
    .then((filePath) => {
      console.log(`生图文章文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateImageArticle
};
