const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const DEFAULT_OPTIONS = {
  promptName: '公众号文章提示词',
  taskKey: 'article',
  label: '公众号文章1',
  streamLabel: '公众号文章1流式输出'
};

const generateArticle = async (summaryPath, outputPath, taskId = null, options = {}) => {
  const settings = { ...DEFAULT_OPTIONS, ...(options || {}) };
  logger.step(`生成${settings.label}`, 'start', taskId);

  const prompt = loadPrompt(settings.promptName);
  const summary = fs.readFileSync(summaryPath, 'utf8');

  logger.info(`读取总结文件: ${summaryPath}`, taskId);
  logger.info(`${settings.label}输入长度: ${summary.length} 字符`, taskId);

  try {
    const article = await callAI(prompt, summary, settings.taskKey, {
      streamToConsole: true,
      streamLabel: settings.streamLabel,
      taskId
    });

    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, article, 'utf8');
    logger.step(`生成${settings.label}`, 'complete', taskId);
    logger.success(`已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step(`生成${settings.label}`, 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

const generateArticle2 = async (summaryPath, outputPath, taskId = null) => generateArticle(summaryPath, outputPath, taskId, {
  promptName: '公众号文章2提示词',
  taskKey: 'article2',
  label: '公众号文章2',
  streamLabel: '公众号文章2流式输出'
});

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 08_gen_article.js <总结文件> <输出文件>');
    process.exit(1);
  }

  generateArticle(args[0], args[1])
    .then((filePath) => {
      console.log(`文章文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateArticle,
  generateArticle2
};
