const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config');
const {settingsStore} = require('../config/settingsStore');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');
const { callImageAI, loadPrompt } = require('./06_gen_summary');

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

const buildCoverPrompt = (article) => {
  const template = loadPrompt('公众号配图提示词').trim();
  const content = String(article || '').trim();

  if (!content) {
    throw new Error('公众号文章2内容为空，无法生成配图');
  }

  return `${template}\n\n【公众号文章2】\n${content}`;
};

const buildCoverPromptFromArticle = (articlePath) => {
  const article = fs.readFileSync(articlePath, 'utf8');
  return buildCoverPrompt(article);
};

// 生图文章直接出图：生图文章本身就是喂给图像模型的“文字蓝图”，
// 出图时在最前面追加固定提示词前缀（图片比例 9:21，红白配色）。
const IMAGE_ARTICLE_PROMPT_PREFIX = '图片比例9:21，红白配色';

const buildImageArticlePrompt = (imageArticle) => {
  const content = String(imageArticle || '').trim();
  if (!content) {
    throw new Error('生图文章内容为空，无法出图');
  }
  const override = settingsStore.get('CANVAS_NODE_PROMPT', '');
  const prefix = typeof override === 'string' && override.trim() ? override.trim() : IMAGE_ARTICLE_PROMPT_PREFIX;
  return `${prefix}\n\n${content}`;
};

const generateCover = async (articlePath, outputDir, taskId = null) => {
  logger.step('生成配图', 'start', taskId);
  ensureDir(outputDir);
  const outputPath = path.join(outputDir, 'cover_01.png');
  await generateCoverFromArticle(articlePath, outputPath, taskId);
  logger.success('已生成 1 张配图', taskId);
  return [outputPath];
};

const generateSingleCover = async (prompt, outputPath, taskId = null, size = null) => {
  logger.step('生成封面', 'start', taskId);
  ensureDir(path.dirname(outputPath));

  try {
    const options = size ? { size } : {};
    const imageUrl = await callImageAI(prompt, 'cover', options);
    await downloadImage(imageUrl, outputPath, taskId);
    logger.step('生成封面', 'complete', taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成封面', 'fail', taskId);
    throw err;
  }
};

const generateCoverFromArticle = async (articlePath, outputPath, taskId = null) => {
  if (!fs.existsSync(articlePath)) {
    throw new Error(`找不到公众号文章文件: ${articlePath}`);
  }

  const prompt = buildCoverPromptFromArticle(articlePath);
  const size = config.ai.imageSizeCover;
  let attempts = 0;

  while (attempts < config.ai.retryCount) {
    attempts += 1;
    try {
      return await generateSingleCover(prompt, outputPath, taskId, size);
    } catch (err) {
      if (attempts >= config.ai.retryCount) {
        logger.error(`生成配图失败: ${err.message}`, taskId);
        throw err;
      }
      logger.warn(`第 ${attempts} 次重试生成配图`, taskId);
      await sleep(config.ai.retryDelay * attempts);
    }
  }

  throw new Error('生成配图失败');
};

const generateCoverFromImageArticle = async (imageArticlePath, outputPath, taskId = null) => {
  if (!fs.existsSync(imageArticlePath)) {
    throw new Error(`找不到生图文章文件: ${imageArticlePath}`);
  }

  const prompt = buildImageArticlePrompt(fs.readFileSync(imageArticlePath, 'utf8'));
  const size = config.ai.imageSizeImageArticle;
  let attempts = 0;

  while (attempts < config.ai.retryCount) {
    attempts += 1;
    try {
      return await generateSingleCover(prompt, outputPath, taskId, size);
    } catch (err) {
      if (attempts >= config.ai.retryCount) {
        logger.error(`生成生图文章配图失败: ${err.message}`, taskId);
        throw err;
      }
      logger.warn(`第 ${attempts} 次重试生成生图文章配图`, taskId);
      await sleep(config.ai.retryDelay * attempts);
    }
  }

  throw new Error('生成生图文章配图失败');
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 10_gen_cover.js <公众号文章文件> <输出目录>');
    console.log('   或: node 10_gen_cover.js --single <提示词> <输出文件>');
    process.exit(1);
  }

  if (args[0] === '--single') {
    runCli(async () => {
      const filePath = await generateSingleCover(args[1], args[2]);
      console.log(`封面图片: ${filePath}`);
    });
  } else {
    runCli(async () => {
      const files = await generateCover(args[0], args[1]);
      console.log(`已生成 ${files.length} 张配图`);
    });
  }
}

module.exports = {
  buildCoverPrompt,
  buildCoverPromptFromArticle,
  buildImageArticlePrompt,
  generateCover,
  generateCoverFromArticle,
  generateCoverFromImageArticle,
  generateSingleCover,
  downloadImage,
  IMAGE_ARTICLE_PROMPT_PREFIX
};
