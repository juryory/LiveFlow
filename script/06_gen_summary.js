/**
 * Generate segmented summaries.
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');
const { settingsStore } = require('../config/settingsStore');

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

const callImageAI = async (prompt, taskKey = 'cover', options = {}) => {
  try {
    const model = aiConfig.getTaskModel(taskKey);
    logger.debug(`生成图片: ${model.sourceName}/${model.modelId} size=${options.size || '默认'}`);
    return await aiConfig.invokeTaskImage(taskKey, prompt, options);
  } catch (err) {
    logger.error(`图片生成失败: ${err.message}`);
    throw err;
  }
};

const loadPrompt = (promptName) => {
  const scopedPrompt = settingsStore.get('CANVAS_NODE_PROMPT');
  if (typeof scopedPrompt === 'string' && scopedPrompt.trim()) return scopedPrompt;
  const promptPath = path.join(__dirname, '..', 'agent', `${promptName}.md`);
  if (fs.existsSync(promptPath)) {
    return fs.readFileSync(promptPath, 'utf8');
  }
  throw new Error(`找不到提示词模板: ${promptName}`);
};

const summarizeSingleFile = async (file, index, total, inputDir, outputDir, baseName, prompt, taskId = null) => {
  const inputPath = path.join(inputDir, file);
  const content = fs.readFileSync(inputPath, 'utf8');
  const outputFile = path.join(outputDir, `${baseName}-分段总结-part${index + 1}.md`);

  logger.info(`处理 ${file} (${index + 1}/${total})`, taskId);

  let attempts = 0;
  while (attempts < config.ai.retryCount) {
    attempts += 1;

    try {
      const summary = await callAI(prompt, content, 'summary');
      fs.writeFileSync(outputFile, summary, 'utf8');
      logger.success(`完成 ${file}`, taskId);
      return outputFile;
    } catch (err) {
      if (attempts >= config.ai.retryCount) {
        logger.error(`处理 ${file} 失败: ${err.message}`, taskId);
        throw err;
      }

      logger.warn(`第 ${attempts} 次重试 ${file}`, taskId);
      await sleep(config.ai.retryDelay * attempts);
    }
  }

  throw new Error(`处理 ${file} 失败`);
};

const generateSummary = async (inputDir, outputDir, taskId = null) => {
  logger.step('生成分段总结', 'start', taskId);
  ensureDir(outputDir);

  const prompt = loadPrompt('分段总结提示词');
  const files = fs.readdirSync(inputDir)
    .filter((file) => /-part\d+(?:\+\d+)?\.txt$/i.test(file))
    .sort();

  if (files.length === 0) {
    logger.error('找不到合并后的字幕文本文件', taskId);
    throw new Error('找不到合并后的字幕文本文件');
  }

  logger.info(`找到 ${files.length} 个字幕文本文件需要总结`, taskId);

  const baseNameMatch = files[0]?.match(/^(.*?)-part\d+(?:\+\d+)?\.txt$/);
  const baseName = baseNameMatch?.[1] || '视频';
  const concurrency = Math.max(1, Math.min(20, Number(config.ai.summaryConcurrency) || 1));
  logger.info(`分段总结并发数: ${concurrency}`, taskId);

  const outputFiles = new Array(files.length);
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const currentIndex = cursor;
      cursor += 1;
      if (currentIndex >= files.length) return;

      outputFiles[currentIndex] = await summarizeSingleFile(
        files[currentIndex],
        currentIndex,
        files.length,
        inputDir,
        outputDir,
        baseName,
        prompt,
        taskId
      );
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, files.length) }, () => worker())
  );

  logger.step('生成分段总结', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 个总结文件`, taskId);
  return outputFiles;
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 06_gen_summary.js <输入目录> <输出目录>');
    process.exit(1);
  }

  runCli(async () => {
    const files = await generateSummary(args[0], args[1]);
    console.log(`已生成 ${files.length} 个总结文件`);
  });
}

module.exports = {
  generateSummary,
  callAI,
  callImageAI,
  loadPrompt
};
