/**
 * 生成分段总结
 * 调用AI模型对每个字幕段落生成总结
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config');
const aiConfig = require('../config/ai');
const logger = require('../utils/logger');
const { ensureDir, sleep } = require('../utils/helpers');

/**
 * 调用AI模型
 * @param {string} prompt - 系统提示词
 * @param {string} content - 用户内容
 * @param {object} model - 模型配置
 * @returns {Promise<string>} AI响应内容
 */
const callAI = async (prompt, content, model = aiConfig.modelA) => {
  const url = `${model.baseUrl}/chat/completions`;

  const headers = aiConfig.getAuthHeaders(model.provider);

  const body = {
    model: model.model,
    messages: [
      { role: 'system', content: prompt },
      { role: 'user', content }
    ],
    temperature: config.ai.temperature,
    top_p: config.ai.topP,
    max_tokens: config.ai.maxTokens
  };

  try {
    logger.debug(`调用AI: ${model.provider}/${model.model}`);

    const response = await axios.post(url, body, {
      headers,
      timeout: 120000 // 2分钟超时
    });

    return response.data.choices[0].message.content;
  } catch (err) {
    if (err.response) {
      logger.error(`AI调用失败: ${err.response.status} - ${JSON.stringify(err.response.data)}`);
    } else {
      logger.error(`AI调用失败: ${err.message}`);
    }
    throw err;
  }
};

/**
 * 调用图片生成API
 * @param {string} prompt - 图片描述
 * @param {object} model - 模型配置
 * @returns {Promise<string>} 图片URL
 */
const callImageAI = async (prompt, model = aiConfig.modelC) => {
  const url = `${model.baseUrl}/images/generations`;

  const headers = aiConfig.getAuthHeaders(model.provider);

  const body = {
    model: model.model,
    prompt,
    n: 1,
    size: '1024x1024',
    response_format: 'url'
  };

  try {
    logger.debug(`生成图片: ${model.provider}/${model.model}`);

    const response = await axios.post(url, body, {
      headers,
      timeout: 120000
    });

    return response.data.data[0].url;
  } catch (err) {
    if (err.response) {
      logger.error(`图片生成失败: ${err.response.status} - ${JSON.stringify(err.response.data)}`);
    } else {
      logger.error(`图片生成失败: ${err.message}`);
    }
    throw err;
  }
};

/**
 * 加载提示词模板
 */
const loadPrompt = (promptName) => {
  const promptPath = path.join(__dirname, '..', 'agent', `${promptName}.md`);
  if (fs.existsSync(promptPath)) {
    return fs.readFileSync(promptPath, 'utf8');
  }
  throw new Error(`找不到提示词模板: ${promptName}`);
};

/**
 * 生成分段总结
 * @param {string} inputDir - 输入目录（包含合并后的字幕文件）
 * @param {string} outputDir - 输出目录
 * @param {string} taskId - 任务ID
 * @returns {Promise<Array>} 生成的总结文件列表
 */
const generateSummary = async (inputDir, outputDir, taskId = null) => {
  logger.step('生成分段总结', 'start', taskId);

  ensureDir(outputDir);

  // 加载提示词
  const prompt = loadPrompt('分段总结提示词');

  // 获取所有合并后的字幕文件
  const files = fs.readdirSync(inputDir)
    .filter(f => f.startsWith('merged_') && f.endsWith('.txt'))
    .sort();

  if (files.length === 0) {
    logger.error('找不到合并后的字幕文件', taskId);
    throw new Error('找不到合并后的字幕文件');
  }

  logger.info(`找到 ${files.length} 个字幕文件需要总结`, taskId);

  const outputFiles = [];
  let retryCount = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const inputPath = path.join(inputDir, file);
    const content = fs.readFileSync(inputPath, 'utf8');

    logger.info(`处理 ${file} (${i + 1}/${files.length})`, taskId);

    let success = false;
    let attempts = 0;

    while (!success && attempts < config.ai.retryCount) {
      attempts++;
      try {
        // 调用AI生成总结
        const summary = await callAI(prompt, content, aiConfig.modelA);

        // 保存总结
        const outputFile = path.join(outputDir, `summary_${file.replace('.txt', '.md')}`);
        fs.writeFileSync(outputFile, summary, 'utf8');
        outputFiles.push(outputFile);

        logger.success(`完成 ${file}`, taskId);
        success = true;
      } catch (err) {
        if (attempts < config.ai.retryCount) {
          retryCount++;
          logger.warn(`第 ${attempts} 次重试 ${file}...`, taskId);
          await sleep(config.ai.retryDelay * attempts);
        } else {
          logger.error(`处理 ${file} 失败: ${err.message}`, taskId);
          throw err;
        }
      }
    }

    // 避免API限流
    if (i < files.length - 1) {
      await sleep(1000);
    }
  }

  logger.step('生成分段总结', 'complete', taskId);
  logger.success(`已生成 ${outputFiles.length} 个总结文件`, taskId);

  return outputFiles;
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 06_gen_summary.js <输入目录> <输出目录>');
    process.exit(1);
  }

  const inputDir = args[0];
  const outputDir = args[1];

  generateSummary(inputDir, outputDir)
    .then(files => {
      console.log(`已生成 ${files.length} 个总结文件`);
      process.exit(0);
    })
    .catch(err => {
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