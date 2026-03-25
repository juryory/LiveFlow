/**
 * Generate segmented summaries.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');

const callAI = async (prompt, content, taskKey = 'summary', options = {}) => {
  try {
    const model = aiConfig.getTaskModel(taskKey);
    logger.debug(`调用AI: ${model.sourceName}/${model.modelId}`);
    return await aiConfig.invokeTaskText(taskKey, prompt, content, options);
  } catch (err) {
    logger.error(`AI调用失败: ${err.message}`);
    throw err;
  }
};

const callImageAI = async (prompt, taskKey = 'cover') => {
  try {
    const model = aiConfig.getTaskModel(taskKey);
    logger.debug(`生成图片: ${model.sourceName}/${model.modelId}`);
    return await aiConfig.invokeTaskImage(taskKey, prompt);
  } catch (err) {
    logger.error(`图片生成失败: ${err.message}`);
    throw err;
  }
};

const loadPrompt = (promptName) => {
  const promptPath = path.join(__dirname, '..', 'agent', `${promptName}.md`);
  if (fs.existsSync(promptPath)) {
    return fs.readFileSync(promptPath, 'utf8');
  }
  throw new Error(`找不到提示词模板: ${promptName}`);
};

const generateSummary = async (inputDir, outputDir, taskId = null) => {
  logger.step('生成分段总结', 'start', taskId);
  ensureDir(outputDir);

  const prompt = loadPrompt('分段总结提示词');
  const files = fs.readdirSync(inputDir)
    .filter((file) => file.endsWith('.txt'))
    .sort();

  if (files.length === 0) {
    logger.error('找不到合并后的字幕文本文件', taskId);
    throw new Error('找不到合并后的字幕文本文件');
  }

  logger.info(`找到 ${files.length} 个字幕文本文件需要总结`, taskId);

  const outputFiles = [];
  const baseNameMatch = files[0]?.match(/^(.*?)-part\d+(?:\+\d+)?\.txt$/);
  const baseName = baseNameMatch?.[1] || '视频';

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const inputPath = path.join(inputDir, file);
    const content = fs.readFileSync(inputPath, 'utf8');

    logger.info(`处理 ${file} (${i + 1}/${files.length})`, taskId);

    let attempts = 0;
    let success = false;

    while (!success && attempts < config.ai.retryCount) {
      attempts += 1;

      try {
        const summary = await callAI(prompt, content, 'summary');
        const outputFile = path.join(outputDir, `${baseName}-分段总结-part${i + 1}.md`);
        fs.writeFileSync(outputFile, summary, 'utf8');
        outputFiles.push(outputFile);
        logger.success(`完成 ${file}`, taskId);
        success = true;
      } catch (err) {
        if (attempts >= config.ai.retryCount) {
          logger.error(`处理 ${file} 失败: ${err.message}`, taskId);
          throw err;
        }

        logger.warn(`第 ${attempts} 次重试 ${file}`, taskId);
        await sleep(config.ai.retryDelay * attempts);
      }
    }

    if (i < files.length - 1) {
      await sleep(1000);
    }
  }

  logger.step('生成分段总结', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 个总结文件`, taskId);
  return outputFiles;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 06_gen_summary.js <输入目录> <输出目录>');
    process.exit(1);
  }

  generateSummary(args[0], args[1])
    .then((files) => {
      console.log(`已生成 ${files.length} 个总结文件`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateSummary,
  callAI,
  callImageAI,
  loadPrompt
};
