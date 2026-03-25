const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');
const { callImageAI } = require('./06_gen_summary');

const downloadImage = async (url, outputPath, taskId = null) => {
  try {
    if (String(url).startsWith('data:')) {
      const base64 = String(url).split(',')[1] || '';
      fs.writeFileSync(outputPath, Buffer.from(base64, 'base64'));
      logger.success(`图片已保存 ${outputPath}`, taskId);
      return outputPath;
    }

    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      timeout: 60000
    });
    fs.writeFileSync(outputPath, response.data);
    logger.success(`图片已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.error(`图片下载失败: ${err.message}`, taskId);
    throw err;
  }
};

const generateCover = async (articlePath, outputDir, taskId = null) => {
  logger.step('生成配图', 'start', taskId);
  ensureDir(outputDir);

  const article = fs.readFileSync(articlePath, 'utf8');
  const paragraphs = article.split(/\n\n+/).filter((item) => item.trim());

  const imagePrompts = [];
  let currentPrompt = '';

  for (const paragraph of paragraphs) {
    if (/^(图片|配图)[:：]\s*/.test(paragraph)) {
      if (currentPrompt) imagePrompts.push(currentPrompt);
      currentPrompt = paragraph.replace(/^(图片|配图)[:：]\s*/, '').trim();
    } else if (currentPrompt) {
      currentPrompt += ` ${paragraph.trim()}`;
    }
  }

  if (currentPrompt) imagePrompts.push(currentPrompt);
  if (imagePrompts.length === 0) imagePrompts.push(article.substring(0, 500));

  logger.info(`将生成 ${imagePrompts.length} 张配图`, taskId);

  const files = [];
  for (let i = 0; i < imagePrompts.length; i += 1) {
    const prompt = imagePrompts[i];
    let attempts = 0;
    let success = false;

    while (!success && attempts < config.ai.retryCount) {
      attempts += 1;
      try {
        const imageUrl = await callImageAI(prompt, 'cover');
        const outputFile = path.join(outputDir, `cover_${String(i + 1).padStart(2, '0')}.png`);
        await downloadImage(imageUrl, outputFile, taskId);
        files.push(outputFile);
        success = true;
      } catch (err) {
        if (attempts >= config.ai.retryCount) {
          logger.error(`生成第 ${i + 1} 张配图失败: ${err.message}`, taskId);
          throw err;
        }
        logger.warn(`第 ${attempts} 次重试第 ${i + 1} 张配图`, taskId);
        await sleep(config.ai.retryDelay * attempts);
      }
    }

    if (i < imagePrompts.length - 1) {
      await sleep(2000);
    }
  }

  logger.step('生成配图', 'complete', taskId);
  logger.success(`已生成 ${files.length} 张配图`, taskId);
  return files;
};

const generateSingleCover = async (prompt, outputPath, taskId = null) => {
  logger.step('生成封面', 'start', taskId);
  ensureDir(path.dirname(outputPath));

  try {
    const imageUrl = await callImageAI(prompt, 'cover');
    await downloadImage(imageUrl, outputPath, taskId);
    logger.step('生成封面', 'complete', taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成封面', 'fail', taskId);
    throw err;
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 10_gen_cover.js <生图文章文件> <输出目录>');
    console.log('   或: node 10_gen_cover.js --single <提示词> <输出文件>');
    process.exit(1);
  }

  if (args[0] === '--single') {
    generateSingleCover(args[1], args[2])
      .then((filePath) => {
        console.log(`封面图片: ${filePath}`);
        process.exit(0);
      })
      .catch((err) => {
        console.error(`错误: ${err.message}`);
        process.exit(1);
      });
  } else {
    generateCover(args[0], args[1])
      .then((files) => {
        console.log(`已生成 ${files.length} 张配图`);
        process.exit(0);
      })
      .catch((err) => {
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
