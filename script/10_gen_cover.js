/**
 * 生成配图
 * 基于生图文章生成AI配图
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');
const { callImageAI } = require('./06_gen_summary');

/**
 * 下载图片
 */
const downloadImage = async (url, outputPath, taskId = null) => {
  try {
    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 60000
    });

    fs.writeFileSync(outputPath, response.data);
    logger.success(`图片已保存: ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.error(`图片下载失败: ${err.message}`, taskId);
    throw err;
  }
};

/**
 * 生成配图
 * @param {string} articlePath - 生图文章文件路径
 * @param {string} outputDir - 输出目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<Array>} 生成的图片路径列表
 */
const generateCover = async (articlePath, outputDir, taskId = null) => {
  logger.step('生成配图', 'start', taskId);

  ensureDir(outputDir);

  // 读取生图文章
  const article = fs.readFileSync(articlePath, 'utf8');

  // 按段落分割，提取图片描述
  const paragraphs = article.split(/\n\n+/).filter(p => p.trim());

  const imagePrompts = [];
  let currentPrompt = '';

  for (const para of paragraphs) {
    // 提取图片描述（以"图片："或"图："开头的行）
    if (para.match(/^[图片图][:：]\s*/)) {
      if (currentPrompt) {
        imagePrompts.push(currentPrompt);
      }
      currentPrompt = para.replace(/^[图片图][:：]\s*/, '').trim();
    } else if (currentPrompt) {
      // 累积描述内容
      currentPrompt += ' ' + para.trim();
    }
  }

  // 添加最后一个
  if (currentPrompt) {
    imagePrompts.push(currentPrompt);
  }

  if (imagePrompts.length === 0) {
    logger.warn('未找到图片描述，使用文章开头生成配图', taskId);
    imagePrompts.push(article.substring(0, 500));
  }

  logger.info(`将生成 ${imagePrompts.length} 张配图`, taskId);

  const outputFiles = [];

  for (let i = 0; i < imagePrompts.length; i++) {
    const prompt = imagePrompts[i];

    logger.info(`生成第 ${i + 1}/${imagePrompts.length} 张图片`, taskId);

    let success = false;
    let attempts = 0;

    while (!success && attempts < config.ai.retryCount) {
      attempts++;
      try {
        const imageUrl = await callImageAI(prompt, aiConfig.modelC);

        const outputFile = path.join(outputDir, `cover_${String(i + 1).padStart(2, '0')}.png`);
        await downloadImage(imageUrl, outputFile, taskId);
        outputFiles.push(outputFile);
        success = true;
      } catch (err) {
        if (attempts < config.ai.retryCount) {
          logger.warn(`第 ${attempts} 次重试...`, taskId);
          await sleep(config.ai.retryDelay * attempts);
        } else {
          logger.error(`生成第 ${i + 1} 张图片失败: ${err.message}`, taskId);
        }
      }
    }

    // 避免API限流
    if (i < imagePrompts.length - 1) {
      await sleep(2000);
    }
  }

  logger.step('生成配图', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 张配图`, taskId);

  return outputFiles;
};

/**
 * 生成单张封面图
 * @param {string} prompt - 图片描述
 * @param {string} outputPath - 输出路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 图片路径
 */
const generateSingleCover = async (prompt, outputPath, taskId = null) => {
  logger.step('生成封面', 'start', taskId);

  ensureDir(path.dirname(outputPath));

  try {
    const imageUrl = await callImageAI(prompt, aiConfig.modelC);
    await downloadImage(imageUrl, outputPath, taskId);
    logger.step('生成封面', 'complete', taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成封面', 'fail', taskId);
    throw err;
  }
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 10_gen_cover.js <生图文章文件> <输出目录>');
    console.log('   或 node 10_gen_cover.js --single <提示词> <输出文件>');
    process.exit(1);
  }

  if (args[0] === '--single') {
    const prompt = args[1];
    const outputPath = args[2];

    generateSingleCover(prompt, outputPath)
      .then(path => {
        console.log(`封面图片: ${path}`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else {
    const articlePath = args[0];
    const outputDir = args[1];

    generateCover(articlePath, outputDir)
      .then(files => {
        console.log(`已生成 ${files.length} 张配图`);
        process.exit(0);
      })
      .catch(err => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  }
}

module.exports = {
  generateCover,
  generateSingleCover,
  downloadImage
};