const fs = require('fs');
const path = require('path');
const config = require('../../config');
const aiConfig = require('../../config/ai');
const logger = require('../../utils/logger');
const {throwIfCancelled, isCancellation} = require('../../utils/cancellation');
const {resolveTextTask} = require('./ai-models');

const INPUT_TEXT_LIMIT = 2 * 1024 * 1024;
const DEFAULT_LLM_PROMPT = '你是一个通用文本助手。请根据用户的要求和材料完成任务，以清晰的 Markdown 输出；不要编造材料中没有的事实。';

async function readInputText(input) {
  if (!input) return '';
  const pieces = [];
  let bytes = 0;
  for await (const piece of fs.createReadStream(input.path)) {
    bytes += piece.length;
    if (bytes > INPUT_TEXT_LIMIT) throw new Error('输入文档超过 2 MB，请拆分后连接到 AI 节点');
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}

async function readAttachments(attachments = []) {
  if (!Array.isArray(attachments) || attachments.length > 10) throw new Error('附件最多为 10 份文档');
  const result = [];
  let bytes = 0;
  for (const attachment of attachments) {
    const text = await readInputText(attachment);
    bytes += Buffer.byteLength(text);
    if (bytes > INPUT_TEXT_LIMIT) throw new Error('附件总内容超过 2 MB，请先拆分材料');
    if (text) result.push({name: attachment.name || '未命名文档', text});
  }
  return result;
}

async function retry(taskId, label, operation) {
  const attempts = Math.max(1, Math.min(5, Number(config.ai.retryCount) || 3));
  const delay = Math.max(0, Math.min(30000, Number(config.ai.retryDelay) || 0));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    throwIfCancelled(taskId);
    try {
      const result = await operation();
      throwIfCancelled(taskId);
      return result;
    } catch (error) {
      throwIfCancelled(taskId);
      const status = error.response?.status;
      if (isCancellation(error) || ['LLM_OUTPUT_LIMIT','LLM_EMPTY'].includes(error.code) || attempt === attempts || (status >= 400 && status < 500 && status !== 429)) throw error;
      logger.warn(`${label}失败，准备第 ${attempt + 1}/${attempts} 次尝试`, taskId);
      for (let remaining = delay; remaining > 0; remaining -= 100) {
        await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
        throwIfCancelled(taskId);
      }
    }
  }
}

async function executeLlm({input, attachments = [], attachmentTexts, parameters = {}, outputPath, taskId, onUsage, detectTruncation = false}) {
  throwIfCancelled(taskId);
  const modelTask = resolveTextTask(parameters.modelTask || 'summary');
  const document = await readInputText(input);
  const text = parameters.text?.trim() || '';
  const customPrompt = parameters.prompt?.trim() || '';
  const materials = attachmentTexts || await readAttachments(attachments);
  if (!document && !text && !customPrompt && !materials.length) throw new Error('请填写用户输入或提示词，或连接／选择有内容的文档附件');
  const content = [text, document && `【连接的文档材料】\n${document}`,
    ...materials.map((material, index) => `【附件 ${index + 1}：${material.name}】\n${material.text}`)].filter(Boolean).join('\n\n') || '请根据以上指令完成任务。';
  const prompt = customPrompt || DEFAULT_LLM_PROMPT;
  const maxTokens = parameters.maxTokens;
  const result = await retry(taskId, 'LLM 文本生成', () => {
    onUsage?.();
    return aiConfig.invokeTaskText(modelTask, prompt, content,
    {taskId, ...(onUsage ? {onUsage} : {}), ...(detectTruncation ? {detectTruncation} : {}), ...(maxTokens !== undefined ? {maxTokens} : {})});
  });
  if (typeof result !== 'string' || !result.trim()) throw new Error('模型未返回有效文本');
  throwIfCancelled(taskId);
  await fs.promises.writeFile(outputPath, result, 'utf8');
  return outputPath;
}

function imageFormat(header) {
  if (header.length >= 8 && header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (header.length >= 3 && header[0] === 255 && header[1] === 216 && header[2] === 255) return 'jpg';
  if (header.length >= 12 && header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('图片模型返回了不支持的格式，仅支持 PNG、JPEG 和 WebP');
}

async function executeImage({input, parameters, outputPath, taskId}) {
  throwIfCancelled(taskId);
  const document = await readInputText(input);
  const prompt = [parameters.prompt?.trim(), document && `【附加文档材料】\n${document}`].filter(Boolean).join('\n\n');
  if (!prompt) throw new Error('请填写图片描述，或连接有内容的文档');
  const pending = path.join(path.dirname(outputPath), 'image-download.pending');
  try {
    const result = await retry(taskId, '图片生成', async () => {
      const image = await aiConfig.invokeTaskImage('cover', prompt, {size: config.ai.imageSizeCover});
      throwIfCancelled(taskId);
      await require('../../script/10_gen_cover').downloadImage(image, pending, taskId);
      throwIfCancelled(taskId);
      const handle = await fs.promises.open(pending, 'r');
      let format;
      try {
        const header = Buffer.alloc(12);
        const {bytesRead} = await handle.read(header, 0, header.length, 0);
        format = imageFormat(header.subarray(0, bytesRead));
      } finally { await handle.close(); }
      return {path: path.join(path.dirname(outputPath), `output.${format}`), format};
    });
    throwIfCancelled(taskId);
    await fs.promises.rename(pending, result.path);
    return result;
  } finally {
    await fs.promises.rm(pending, {force: true});
  }
}

module.exports = {INPUT_TEXT_LIMIT, DEFAULT_LLM_PROMPT, readInputText, readAttachments, imageFormat, executeLlm, executeImage};
