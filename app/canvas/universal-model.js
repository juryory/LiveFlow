const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../../config');
const aiConfig = require('../../config/ai');
const {normalizeBaseUrl, normalizeProtocol, getResolvedApiKey, DEFAULT_ANTHROPIC_VERSION} = require('../../config/aiProviderAdapters');
const {throwIfCancelled, isCancelled} = require('../../utils/cancellation');

const MEDIA_FILE_LIMIT = 20 * 1024 * 1024;
const MEDIA_TOTAL_LIMIT = 40 * 1024 * 1024;
const DEEP_INSTRUCTION = '补充要求：请先进行更充分的分析和推敲，再给出最终答案；输出保持结论清晰，避免冗长展示中间链路。';
const CAPABILITIES = {image: ['vision', '图片理解'], audio: ['audio_input', '音频理解'], video: ['video_input', '视频理解']};
const AUDIO_MIMES = {mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg'};
const VIDEO_MIMES = {mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', webm: 'video/webm', m4v: 'video/mp4'};

function mediaLimitError() {
  return new Error('媒体输入每个文件最多 20 MB，总计最多 40 MB；请先剪辑或压缩后再输入。');
}

function imageMime(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  throw new Error('图片实际内容不是支持的 PNG、JPEG、WebP 或 GIF；请先转换图片格式。');
}

function proxyOptions(source) {
  const value = String(source.advanced?.proxyUrl || '').trim();
  if (!value) {
    try{if(['localhost','127.0.0.1','[::1]'].includes(new URL(source.baseUrl).hostname))return {proxy:false};}catch{}
    return {};
  }
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error();
    return {proxy: {protocol: url.protocol.slice(0, -1), host: url.hostname,
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      ...(url.username ? {auth: {username: decodeURIComponent(url.username), password: decodeURIComponent(url.password)}} : {})}};
  } catch (_) {throw new Error('模型代理地址无效，请使用有效的 HTTP/HTTPS 代理地址。');}
}

function baseUrl(source, protocol) {
  const value = normalizeBaseUrl(source.baseUrl, protocol);
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
  } catch (_) {throw new Error('模型服务地址无效，请检查模型源的 HTTP/HTTPS Base URL。');}
  return value;
}

function conversationMessages(messages, reasoningMode) {
  if (!Array.isArray(messages) || !messages.length || messages.some(message => !message
    || !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string')) {
    throw new Error('会话消息必须包含 system、user 或 assistant 角色及文字内容。');
  }
  const result = messages.map(message => ({role: message.role, content: message.content}));
  // Match the existing invokeText strategy, without exposing an internal chain of thought.
  if (reasoningMode === 'deep') {
    const system = result.findLast ? result.findLast(message => message.role === 'system') : [...result].reverse().find(message => message.role === 'system');
    if (system) system.content += `\n\n${DEEP_INSTRUCTION}`;
    else result.unshift({role: 'system', content: DEEP_INSTRUCTION});
  }
  return result;
}

async function readMedia(media, source, protocol, taskId) {
  if (!Array.isArray(media)) throw new Error('媒体输入列表无效。');
  let plannedTotal = 0;
  // Inspect every size before allocating any media body, including an 8 GB recording.
  for (const item of media) {
    throwIfCancelled(taskId);
    const capability = CAPABILITIES[item?.type];
    if (!capability) throw new Error('多模态输入仅接受图片、音频或视频；文档请先解析为文字。');
    if (!source.capabilities?.includes(capability[0])) throw new Error(`所选模型未配置${capability[1]}能力，请在系统设置中选择支持此能力的模型。`);
    if (protocol === 'anthropic' && item.type !== 'image') throw new Error('Anthropic 协议仅支持图片理解；音频和视频请改用 Gemini 协议或先转写为文字。');
    if (protocol === 'openai-compatible' && item.type === 'video') throw new Error('OpenAI 兼容接口的视频输入格式不统一；请改用 Gemini 协议或先转写／提取画面。');
    if (typeof item.path !== 'string' || !item.path) throw new Error('媒体文件路径无效。');
    let stats;
    try {stats = await fs.promises.stat(item.path);} catch (_) {throw new Error('媒体文件不存在或无法读取，请重新导入素材。');}
    if (!stats.isFile()) throw new Error('媒体输入必须是本地文件。');
    plannedTotal += stats.size;
    if (stats.size > MEDIA_FILE_LIMIT || plannedTotal > MEDIA_TOTAL_LIMIT) throw mediaLimitError();
  }
  let total = 0;
  const result = [];
  for (const item of media) {
    let size = 0;
    const pieces = [];
    for await (const chunk of fs.createReadStream(item.path)) {
      throwIfCancelled(taskId);
      size += chunk.length;
      total += chunk.length;
      if (size > MEDIA_FILE_LIMIT || total > MEDIA_TOTAL_LIMIT) throw mediaLimitError();
      pieces.push(chunk);
    }
    const bytes = Buffer.concat(pieces);
    if (!bytes.length) throw new Error('媒体文件为空，请重新导入有效素材。');
    const format = String(item.format || path.extname(item.path).slice(1)).toLowerCase().replace(/^\./, '');
    const mimeType = item.type === 'image' ? imageMime(bytes) : (item.type === 'audio' ? AUDIO_MIMES[format] : VIDEO_MIMES[format]);
    if (!mimeType) throw new Error(item.type === 'audio' ? '该音频格式不受当前接口支持，请先转为 WAV 或 MP3。' : '该视频格式不受当前接口支持，请先转为 MP4 或 WebM。');
    if (protocol === 'openai-compatible' && item.type === 'audio' && !['wav', 'mp3'].includes(format)) throw new Error('OpenAI 兼容协议的音频输入仅支持 WAV 和 MP3，请先转码。');
    result.push({type: item.type, format, mimeType, data: bytes.toString('base64')});
  }
  throwIfCancelled(taskId);
  return result;
}

function addMediaToUser(messages, media, protocol) {
  if (!media.length) return messages;
  const result = messages.map(message => ({...message, ...(message.parts ? {parts: [...message.parts]} : {})}));
  let index = result.length - 1;
  while (index >= 0 && result[index].role !== 'user') index--;
  if (index < 0) {result.push({role: 'user', content: '请理解附加媒体并完成任务。', ...(protocol === 'gemini' ? {parts: [{text: '请理解附加媒体并完成任务。'}]} : {})}); index = result.length - 1;}
  const text = result[index].content;
  if (protocol === 'openai-compatible') result[index].content = [
    ...(text ? [{type: 'text', text}] : []), ...media.map(item => item.type === 'image'
      ? {type: 'image_url', image_url: {url: `data:${item.mimeType};base64,${item.data}`}}
      : {type: 'input_audio', input_audio: {data: item.data, format: item.format}})
  ];
  else if (protocol === 'anthropic') result[index].content = [
    ...media.map(item => ({type: 'image', source: {type: 'base64', media_type: item.mimeType, data: item.data}})),
    ...(text ? [{type: 'text', text}] : [])
  ];
  else result[index].parts.push(...media.map(item => ({inlineData: {mimeType: item.mimeType, data: item.data}})));
  return result;
}

function textResult(data, protocol) {
  let value;
  if (protocol === 'anthropic') value = (Array.isArray(data?.content) ? data.content : []).filter(part => part?.type === 'text').map(part => part.text || '').join('\n');
  else if (protocol === 'gemini') {
    const parts = data?.candidates?.[0]?.content?.parts;
    value = (Array.isArray(parts) ? parts : []).filter(part => part && !part.thought).map(part => part.text || '').join('\n');
  }
  else {
    const content = data?.choices?.[0]?.message?.content;
    value = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n') : '';
  }
  if (typeof value !== 'string' || !value.trim()) throw new Error('模型没有返回有效文本。');
  return value;
}

async function invokeConversation({modelTask = 'summary', messages, media = [], parameters = {}, taskId} = {}) {
  throwIfCancelled(taskId);
  const controls=require('../../config/model-controls');
  return controls.run(aiConfig.getTaskModel(modelTask),'text',taskId,async source=>{

  const protocol = normalizeProtocol(source.protocol);
  const key = getResolvedApiKey(source);
  if (!key) throw new Error('所选模型源缺少 API Key，请先在系统设置中配置。');
  const endpoint = baseUrl(source, protocol);
  const proxy = proxyOptions(source);
  const chat = conversationMessages(messages, parameters.reasoningMode || source.reasoningMode || 'normal');
  const encoded = await readMedia(media, source, protocol, taskId);
  const settings = config.ai;
  const maxTokens=controls.outputBudget(source,Number(parameters.maxTokens)>0?Number(parameters.maxTokens):settings.maxTokens,JSON.stringify(chat));
  const temperature = parameters.temperature ?? settings.temperature;
  const topP = parameters.topP ?? settings.topP;
  let url, body;
  let headers = {'Content-Type': 'application/json'};
  if (protocol === 'anthropic') {
    const turns = chat.filter(message => message.role !== 'system');
    body = {...controls.reasoning(source,source.modelId,source.limits?.reasoning),model: source.modelId || source.model, system: chat.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
      messages: addMediaToUser(turns.length ? turns : [{role: 'user', content: '请根据以上指令完成任务。'}], encoded, protocol), max_tokens: maxTokens};
    url = `${endpoint}/messages`;
    headers = {...headers, 'x-api-key': key, 'anthropic-version': source.advanced?.anthropicVersion || DEFAULT_ANTHROPIC_VERSION};
  } else if (protocol === 'gemini') {
    const turns = chat.filter(message => message.role !== 'system').map(message => ({role: message.role === 'assistant' ? 'model' : 'user', content: message.content, parts: [{text: message.content}]}));
    const contents = addMediaToUser(turns.length ? turns : [{role: 'user', content: '请根据以上指令完成任务。', parts: [{text: '请根据以上指令完成任务。'}]}], encoded, protocol).map(({role, parts}) => ({role, parts}));
    body = {systemInstruction: {parts: chat.filter(message => message.role === 'system').map(message => ({text: message.content}))}, contents,
      generationConfig: {temperature, topP, maxOutputTokens: maxTokens}};
    if (!body.systemInstruction.parts.length) delete body.systemInstruction;
    url = `${endpoint}/models/${encodeURIComponent(String(source.modelId || source.model).replace(/^models\//, ''))}:generateContent`;
    headers = {...headers, 'x-goog-api-key': key};
  } else {
    body = {...controls.reasoning(source,source.modelId,source.limits?.reasoning),model: source.modelId || source.model, messages: addMediaToUser(chat, encoded, protocol), temperature, top_p: topP, max_tokens: maxTokens};
    url = `${endpoint}/chat/completions`;
    headers = {...headers, Authorization: `Bearer ${key}`};
  }
  const controller = new AbortController();
  const timer = taskId ? setInterval(() => {if (isCancelled(taskId)) controller.abort();}, 200) : null;
  timer?.unref?.();
  try {
    throwIfCancelled(taskId);
    const response = await axios.post(url, body, {headers, signal: controller.signal,
      timeout: source.limits?.timeout*1000 || Math.max(120000, Number(settings.textTimeoutMs) || 600000), ...proxy});
    throwIfCancelled(taskId);
    return textResult(response.data, protocol);
  } catch (error) {
    throwIfCancelled(taskId);
    // Axios errors carry request headers, URLs and proxy credentials. Never expose that object.
    if (!error.isAxiosError && !error.response && !error.config) throw error;
    const status = Number(error.response?.status);
    const failure = new Error(Number.isInteger(status) ? `模型服务请求失败（HTTP ${status}），请检查服务地址、密钥和模型配置。`
      : error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' ? '模型服务请求超时，请稍后重试。' : '模型服务连接失败，请检查服务地址和网络。');
    if (Number.isInteger(status)) failure.response = {status};
    throw failure;
  } finally {if (timer) clearInterval(timer);}
  });
}

module.exports = {invokeConversation, MEDIA_FILE_LIMIT, MEDIA_TOTAL_LIMIT};
