const axios = require('axios');
const config = require('./index');
const { settingsStore } = require('./settingsStore');
const logger = require('../utils/logger');

const PROTOCOLS = {
  OPENAI: 'openai-compatible',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini'
};

const DEFAULT_BASE_URLS = {
  [PROTOCOLS.OPENAI]: 'https://api.openai.com/v1',
  [PROTOCOLS.ANTHROPIC]: 'https://api.anthropic.com/v1',
  [PROTOCOLS.GEMINI]: 'https://generativelanguage.googleapis.com/v1beta'
};

const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

function normalizeProtocol(protocol) {
  const value = String(protocol || PROTOCOLS.OPENAI).trim().toLowerCase();
  if (value === 'openai' || value === 'openai-compatible') return PROTOCOLS.OPENAI;
  if (value === 'anthropic') return PROTOCOLS.ANTHROPIC;
  if (value === 'gemini') return PROTOCOLS.GEMINI;
  return PROTOCOLS.OPENAI;
}

function normalizeBaseUrl(baseUrl, protocol) {
  const fallback = DEFAULT_BASE_URLS[normalizeProtocol(protocol)] || DEFAULT_BASE_URLS[PROTOCOLS.OPENAI];
  return String(baseUrl || fallback).trim().replace(/\/+$/, '');
}

function normalizeCapabilities(capabilities) {
  const input = Array.isArray(capabilities) ? capabilities : [capabilities];
  const normalized = Array.from(new Set(
    input
      .map((item) => String(item || '').trim().toLowerCase())
      .filter((item) => ['text', 'image', 'vision', 'audio_input', 'video_input'].includes(item))
  ));
  return normalized.length ? normalized : ['text'];
}

function normalizeGeminiModelId(modelId) {
  return String(modelId || '').trim().replace(/^models\//i, '');
}

function detectReasoningSupport(modelLike) {
  const id = String(
    modelLike?.id
    || modelLike?.label
    || modelLike?.name
    || modelLike?.baseModelId
    || ''
  ).toLowerCase();

  if (!id) return false;

  return /(reason|thinking|qwen3\.5-plus|qwen3-max|glm-5|glm-4\.7|kimi-k2\.5|minimax-m2\.5)/.test(id);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultSourceName(protocol, baseUrl) {
  const normalizedProtocol = normalizeProtocol(protocol);
  try {
    const url = new URL(normalizeBaseUrl(baseUrl, normalizedProtocol));
    return `${normalizedProtocol} 路 ${url.host}`;
  } catch (err) {
    return normalizedProtocol;
  }
}

function maskSecret(secret) {
  return secret ? '__SET__' : '';
}

function normalizeModel(model, existingModel = null) {
  const fallbackId = existingModel?.id || `model-${Date.now()}`;
  const id = String(model?.id || fallbackId).trim();
  const label = String(model?.label || existingModel?.label || id).trim() || id;
  const detectionSource = String(model?.detectionSource || existingModel?.detectionSource || 'manual').trim();
  const manualOverride = Boolean(model?.manualOverride ?? existingModel?.manualOverride);
  const capabilities = normalizeCapabilities(model?.capabilities || existingModel?.capabilities || ['text']);
  const supportsReasoning = Boolean(
    model?.supportsReasoning
    ?? existingModel?.supportsReasoning
    ?? detectReasoningSupport(model || existingModel)
  );

  return {
    id,
    label,
    capabilities,
    supportsReasoning,
    detectionSource,
    manualOverride,
    ...(typeof model?.listed==='boolean'?{listed:model.listed}:{}),
    ...(model?.limits||existingModel?.limits?{limits:require('./model-controls').limits(model?.limits??existingModel.limits)}:{}),
    lastTest: model?.lastTest===null?null:model?.lastTest || existingModel?.lastTest || null
  };
}

function normalizeSource(source, existingSource = null) {
  const protocol = normalizeProtocol(source?.protocol || existingSource?.protocol);
  const existingModels = new Map((existingSource?.models || []).map((item) => [item.id, item]));
  const incomingModels = Array.isArray(source?.models) ? source.models : (existingSource?.models || []);
  const normalizedModels = incomingModels
    .map((item) => normalizeModel(item, existingModels.get(item?.id)))
    .map((item) => (
      protocol === PROTOCOLS.GEMINI
        ? { ...item, id: normalizeGeminiModelId(item.id), label: item.label || normalizeGeminiModelId(item.id) }
        : item
    ))
    .filter((item, index, list) => item.id && list.findIndex((entry) => entry.id === item.id) === index);

  let apiKey = source?.apiKey;
  if (apiKey === '__SET__') {
    apiKey = existingSource?.apiKey || '';
  } else if (apiKey === '' && existingSource?.apiKey) {
    apiKey = existingSource.apiKey;
  } else {
    apiKey = String(apiKey || '').trim();
  }

  const advanced = {
    ...(existingSource?.advanced || {}),
    ...(source?.advanced || {})
  };

  return {
    id: String(source?.id || existingSource?.id || `source-${Date.now()}`).trim(),
    name: String(source?.name || existingSource?.name || defaultSourceName(protocol, source?.baseUrl || existingSource?.baseUrl)).trim()
      || defaultSourceName(protocol, source?.baseUrl || existingSource?.baseUrl),
    protocol,
    baseUrl: normalizeBaseUrl(source?.baseUrl || existingSource?.baseUrl, protocol),
    apiKey,
    advanced,
    models: normalizedModels,
    lastConnectionTest: source?.lastConnectionTest || existingSource?.lastConnectionTest || null
  };
}

function getResolvedApiKey(source) {
  if (source.apiKey && source.apiKey !== '__SET__') return source.apiKey;

  const legacyCredentialKey = source.advanced?.legacyCredentialKey;
  if (legacyCredentialKey) {
    return settingsStore.get(legacyCredentialKey, '');
  }

  return '';
}

function toPublicSource(source) {
  const cloned = clone(source);
  cloned.apiKey = maskSecret(cloned.apiKey);
  return cloned;
}

function getOpenAIHeaders(source) {
  return {
    Authorization: `Bearer ${getResolvedApiKey(source)}`,
    'Content-Type': 'application/json'
  };
}

function getAnthropicHeaders(source) {
  return {
    'x-api-key': getResolvedApiKey(source),
    'anthropic-version': source.advanced?.anthropicVersion || DEFAULT_ANTHROPIC_VERSION,
    'Content-Type': 'application/json'
  };
}

function getAxiosProxyConfig(source) {
  const proxyUrl = String(source?.advanced?.proxyUrl || '').trim();
  if (!proxyUrl) {
    try{if(['localhost','127.0.0.1','[::1]'].includes(new URL(source.baseUrl).hostname))return {proxy:false};}catch{}
    return {};
  }

  let parsed;
  try {
    parsed = new URL(proxyUrl);
  } catch (err) {
    throw new Error(`无效的代理地址: ${proxyUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`当前仅支持 HTTP/HTTPS 代理: ${proxyUrl}`);
  }

  return {
    proxy: {
      protocol: parsed.protocol.replace(':', ''),
      host: parsed.hostname,
      port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
      auth: parsed.username
        ? {
            username: decodeURIComponent(parsed.username),
            password: decodeURIComponent(parsed.password || '')
          }
        : undefined
    }
  };
}

function buildGeminiUrl(source, requestPath, query = {}) {
  const baseUrl = normalizeBaseUrl(source.baseUrl, PROTOCOLS.GEMINI);
  const url = new URL(`${baseUrl}${requestPath}`);
  url.searchParams.set('key', getResolvedApiKey(source));

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
}

function isLikelyAuthError(message = '', code = '') {
  const haystack = `${code} ${message}`.toLowerCase();
  return haystack.includes('authfailure')
    || haystack.includes('unauthorized')
    || haystack.includes('invalidcredential')
    || haystack.includes('signature')
    || haystack.includes('credential');
}

function detectOpenAICapabilities(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (/(dall|flux|stable-diffusion|midjourney|imagen|image|sdxl)/.test(id)) {
    return ['image'];
  }
  return ['text'];
}

function detectAnthropicCapabilities() {
  return ['text'];
}

function detectGeminiCapabilities(model) {
  const id = String(model?.baseModelId || model?.name || '').toLowerCase();
  if (id.includes('imagen')) {
    return ['image'];
  }
  if (id.includes('-image')) {
    return ['text', 'image'];
  }
  return ['text'];
}

function normalizeDiscoveredModel(model) {
  return {
    id: model.id,
    label: model.label || model.id,
    capabilities: normalizeCapabilities(model.capabilities),
    supportsReasoning: Boolean(model.supportsReasoning ?? detectReasoningSupport(model)),
    detectionSource: model.detectionSource || 'discovery',
    manualOverride: Boolean(model.manualOverride),
    ...(model.limits?{limits:model.limits}:{}),
    lastTest: model.lastTest || null
  };
}

async function discoverOpenAIModels(source) {
  const response = await axios.get(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.OPENAI)}/models`, {
    headers: getOpenAIHeaders(source),
    timeout: 30000,
    ...getAxiosProxyConfig(source)
  });

  const items = Array.isArray(response.data?.data) ? response.data.data : [];
  return items.map((item) => normalizeDiscoveredModel({
    limits:require('./model-controls').discovered(item),
    id: item.id,
    label: item.id,
    capabilities: detectOpenAICapabilities(item.id),
    detectionSource: 'discovery'
  }));
}

async function discoverAnthropicModels(source) {
  const response = await axios.get(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.ANTHROPIC)}/models`, {
    headers: getAnthropicHeaders(source),
    timeout: 30000,
    ...getAxiosProxyConfig(source)
  });

  const items = Array.isArray(response.data?.data) ? response.data.data : [];
  return items.map((item) => normalizeDiscoveredModel({
    limits:require('./model-controls').discovered(item),
    id: item.id,
    label: item.display_name || item.id,
    capabilities: detectAnthropicCapabilities(item),
    detectionSource: 'discovery'
  }));
}

async function discoverGeminiModels(source) {
  const response = await axios.get(buildGeminiUrl(source, '/models', { pageSize: 100 }), {
    timeout: 30000,
    ...getAxiosProxyConfig(source)
  });

  const items = Array.isArray(response.data?.models) ? response.data.models : [];
  return items.map((item) => normalizeDiscoveredModel({
    limits:require('./model-controls').discovered(item),
    id: item.baseModelId || String(item.name || '').replace(/^models\//, ''),
    label: item.displayName || item.baseModelId || String(item.name || '').replace(/^models\//, ''),
    capabilities: detectGeminiCapabilities(item),
    detectionSource: 'discovery'
  }));
}

async function discoverModels(rawSource) {
  const source = normalizeSource(rawSource);

  if (!getResolvedApiKey(source)) {
    throw new Error('缺少 API Key，无法获取模型列表');
  }

  if (source.protocol === PROTOCOLS.ANTHROPIC) {
    return discoverAnthropicModels(source);
  }
  if (source.protocol === PROTOCOLS.GEMINI) {
    return discoverGeminiModels(source);
  }
  return discoverOpenAIModels(source);
}

async function testConnection(rawSource) {
  const source = normalizeSource(rawSource);

  if (!getResolvedApiKey(source)) {
    throw new Error('缺少 API Key，无法测试连接');
  }

  if (source.protocol === PROTOCOLS.ANTHROPIC) {
    await axios.get(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.ANTHROPIC)}/models`, {
      headers: getAnthropicHeaders(source),
      timeout: 30000,
      ...getAxiosProxyConfig(source)
    });
  } else if (source.protocol === PROTOCOLS.GEMINI) {
    await axios.get(buildGeminiUrl(source, '/models', { pageSize: 1 }), {
      timeout: 30000,
      ...getAxiosProxyConfig(source)
    });
  } else {
    await axios.get(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.OPENAI)}/models`, {
      headers: getOpenAIHeaders(source),
      timeout: 30000,
      ...getAxiosProxyConfig(source)
    });
  }

  return {
    success: true,
    message: '连接成功',
    testedAt: new Date().toISOString()
  };
}

function parseOpenAITextResponse(data, options = {}) {
  const choice = data?.choices?.[0];
  if (options.detectTruncation && choice?.finish_reason === 'length') {
    const used = Number(data.usage?.completion_tokens) || resolveMaxTokens(options);
    const reasoning = Number(data.usage?.completion_tokens_details?.reasoning_tokens);
    const detail = Number.isFinite(reasoning) ? '，其中推理用量 ' + reasoning : '';
    throw Object.assign(new Error('模型输出被截断（已用 ' + used + ' token' + detail + '）'), {code:'LLM_OUTPUT_LIMIT'});
  }
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text === 'string' && text.trim()) {
    return text;
  }
  if(options.detectTruncation){
    const used=data.usage?.completion_tokens;
    const reason=data.usage?.completion_tokens_details?.reasoning_tokens;
    throw Object.assign(Error('模型没有返回有效文本（结束原因 '+String(choice?.finish_reason||'未知').slice(0,40)+'，输出 '+(used??'未知')+'，推理 '+(reason??'未知')+'）'),{code:'LLM_EMPTY'});
  }
  throw new Error('模型没有返回有效文本');
}

function parseAnthropicTextResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks
    .filter((item) => item?.type === 'text')
    .map((item) => item.text)
    .join('\n')
    .trim();

  if (text) {
    return text;
  }

  throw new Error('模型没有返回有效文本');
}

function parseGeminiTextResponse(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter(part=>!part?.thought)
    .map((part) => part?.text || '')
    .join('\n')
    .trim();

  if (text) {
    return text;
  }

  throw new Error('模型没有返回有效文本');
}

function applyReasoningPrompt(prompt, reasoningMode) {
  if (reasoningMode !== 'deep') return prompt;
  return `${prompt}\n\n补充要求：请先进行更充分的分析和推敲，再给出最终答案；输出保持结论清晰，避免冗长展示中间链路。`;
}

function getTextTimeoutMs() {
  const timeout = Number(config.ai.textTimeoutMs) || 600000;
  return Math.max(timeout, 120000);
}

function getImageTimeoutMs() {
  // 图像生成（尤其是密集的竖版信息图）可能远慢于普通封面，默认放宽到 5 分钟
  const timeout = Number(config.ai.imageTimeoutMs) || 300000;
  return Math.max(timeout, 120000);
}

// 输出 token 上限：允许调用方按任务覆盖（如 HTML 长图需要远大于默认 4096）
function resolveMaxTokens(options = {}) {
  const override = Number(options.maxTokens);
  return Number.isFinite(override) && override > 0 ? override : config.ai.maxTokens;
}

function normalizeStreamText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        return item?.text || item?.content || item?.value || '';
      })
      .join('');
  }
  return content.text || content.content || '';
}

function emitStreamStart(options, source, modelId) {
  if (!options.streamToConsole) return;
  const label = options.streamLabel || 'AI';
  logger.streamStart(`${label} ${source.name}/${modelId}`, options.taskId || null);
}

function emitStreamChunk(options, chunk) {
  if (!options.streamToConsole || !chunk) return;
  logger.streamChunk(chunk, options.taskId || null);
}

function emitStreamEnd(options) {
  if (!options.streamToConsole) return;
  logger.streamEnd(options.taskId || null);
}

async function readSseStream(stream, onPayload) {
  let buffer = '';

  await new Promise((resolve, reject) => {
    stream.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;

        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;

        try {
          onPayload(JSON.parse(data));
        } catch (err) {
          // Ignore heartbeat and non-JSON frames.
        }
      }
    });

    stream.on('end', resolve);
    stream.on('error', reject);
  });
}

async function invokeOpenAITextStream(source, modelId, finalPrompt, content, options) {
  emitStreamStart(options, source, modelId);
  let output = '';

  try {
    const response = await axios.post(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.OPENAI)}/chat/completions`, {
      model: modelId,
      stream: true,
      messages: [
        { role: 'system', content: finalPrompt },
        { role: 'user', content }
      ],
      temperature: config.ai.temperature,
      top_p: config.ai.topP,
      max_tokens: resolveMaxTokens(options)
    }, {
      headers: getOpenAIHeaders(source),
      timeout: options.timeoutMs || getTextTimeoutMs(),
      responseType: 'stream',
      ...getAxiosProxyConfig(source)
    });

    await readSseStream(response.data, (payload) => {
      const delta = normalizeStreamText(payload?.choices?.[0]?.delta?.content);
      if (!delta) return;
      output += delta;
      emitStreamChunk(options, delta);
    });
  } finally {
    emitStreamEnd(options);
  }

  if (!output.trim()) {
    throw new Error('模型没有返回有效文本');
  }

  return output;
}

async function invokeAnthropicTextStream(source, modelId, finalPrompt, content, options) {
  emitStreamStart(options, source, modelId);
  let output = '';

  try {
    const response = await axios.post(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.ANTHROPIC)}/messages`, {
      model: modelId,
      system: finalPrompt,
      stream: true,
      messages: [{ role: 'user', content }],
      max_tokens: resolveMaxTokens(options)
    }, {
      headers: getAnthropicHeaders(source),
      timeout: options.timeoutMs || getTextTimeoutMs(),
      responseType: 'stream',
      ...getAxiosProxyConfig(source)
    });

    await readSseStream(response.data, (payload) => {
      const delta = normalizeStreamText(
        payload?.delta?.text
        || payload?.content_block?.text
      );
      if (!delta) return;
      output += delta;
      emitStreamChunk(options, delta);
    });
  } finally {
    emitStreamEnd(options);
  }

  if (!output.trim()) {
    throw new Error('模型没有返回有效文本');
  }

  return output;
}

async function invokeText(rawSource, modelId, prompt, content, options = {}) {
  const source = normalizeSource(rawSource);
  const finalPrompt = applyReasoningPrompt(prompt, options.reasoningMode || 'normal');
  const resolvedModelId = source.protocol === PROTOCOLS.GEMINI ? normalizeGeminiModelId(modelId) : modelId;

  if (source.protocol === PROTOCOLS.ANTHROPIC) {
    if (options.streamToConsole) {
      return invokeAnthropicTextStream(source, modelId, finalPrompt, content, options);
    }

    const response = await axios.post(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.ANTHROPIC)}/messages`, {
      model: modelId,
      system: finalPrompt,
      messages: [{ role: 'user', content }],
      max_tokens: resolveMaxTokens(options)
    }, {
      headers: getAnthropicHeaders(source),
      timeout: options.timeoutMs || getTextTimeoutMs(),
      ...getAxiosProxyConfig(source)
    });

    options.onUsage?.(response.data?.usage || response.data?.usageMetadata || {});
    return parseAnthropicTextResponse(response.data);
  }

  if (source.protocol === PROTOCOLS.GEMINI) {
    if (options.streamToConsole) {
      logger.warn('Gemini 当前调用链路暂不支持流式终端输出，将回退为常规请求', options.taskId || null);
    }

    const response = await axios.post(buildGeminiUrl(source, `/models/${encodeURIComponent(resolvedModelId)}:generateContent`), {
      systemInstruction: {
        parts: [{ text: finalPrompt }]
      },
      contents: [{
        role: 'user',
        parts: [{ text: content }]
      }],
      generationConfig: {
        temperature: config.ai.temperature,
        topP: config.ai.topP,
        maxOutputTokens: resolveMaxTokens(options)
      }
    }, {
      headers: { 'Content-Type': 'application/json' },
      timeout: options.timeoutMs || getTextTimeoutMs(),
      ...getAxiosProxyConfig(source)
    });

    options.onUsage?.(response.data?.usage || response.data?.usageMetadata || {});
    return parseGeminiTextResponse(response.data);
  }

  if (options.streamToConsole) {
    return invokeOpenAITextStream(source, resolvedModelId, finalPrompt, content, options);
  }

  const response = await axios.post(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.OPENAI)}/chat/completions`, {
    model: resolvedModelId,
    ...require('./model-controls').reasoning(source,modelId,options.reasoningMode==='off'||options.detectTruncation||options.explicitMode?options.reasoningMode:undefined),
    messages: [
      { role: 'system', content: finalPrompt },
      { role: 'user', content }
    ],
    temperature: config.ai.temperature,
    top_p: config.ai.topP,
    max_tokens: resolveMaxTokens(options)
  }, {
    headers: getOpenAIHeaders(source),
    timeout: options.timeoutMs || getTextTimeoutMs(),
    ...getAxiosProxyConfig(source)
  });

  options.onUsage?.(response.data?.usage || response.data?.usageMetadata || {});
  return parseOpenAITextResponse(response.data, options);
}

function toDataUri(mimeType, base64Data) {
  return `data:${mimeType};base64,${base64Data}`;
}

async function invokeImage(rawSource, modelId, prompt, options = {}) {
  const source = normalizeSource(rawSource);
  const resolvedModelId = source.protocol === PROTOCOLS.GEMINI ? normalizeGeminiModelId(modelId) : modelId;
  // size 仅 OpenAI 兼容协议的 images/generations 使用；Gemini generateContent 无此参数
  const size = String(options.size || '1024x1024').trim() || '1024x1024';

  if (source.protocol === PROTOCOLS.ANTHROPIC) {
    throw new Error('Anthropic 协议当前不支持图片生成');
  }

  if (source.protocol === PROTOCOLS.GEMINI) {
    const response = await axios.post(buildGeminiUrl(source, `/models/${encodeURIComponent(resolvedModelId)}:generateContent`), {
      contents: [{
        role: 'user',
        parts: [{ text: `${prompt}\n\n请输出图片结果。` }]
      }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE']
      }
    }, {
      headers: { 'Content-Type': 'application/json' },
      timeout: options.timeoutMs || getImageTimeoutMs(),
      ...getAxiosProxyConfig(source)
    });

    const parts = response.data?.candidates?.[0]?.content?.parts || [];
    const inlineData = parts.find((part) => part?.inlineData?.data || part?.inline_data?.data);

    if (inlineData?.inlineData?.data) {
      return toDataUri(inlineData.inlineData.mimeType || 'image/png', inlineData.inlineData.data);
    }
    if (inlineData?.inline_data?.data) {
      return toDataUri(inlineData.inline_data.mimeType || 'image/png', inlineData.inline_data.data);
    }

    throw new Error('模型未返回图片内容');
  }

  const response = await axios.post(`${normalizeBaseUrl(source.baseUrl, PROTOCOLS.OPENAI)}/images/generations`, {
    model: resolvedModelId,
    prompt,
    n: 1,
    size
  }, {
    headers: getOpenAIHeaders(source),
    timeout: options.timeoutMs || getImageTimeoutMs(),
    ...getAxiosProxyConfig(source)
  });

  const image = response.data?.data?.[0];
  if (image?.url) return image.url;
  if (image?.b64_json) return toDataUri('image/png', image.b64_json);

  throw new Error('模型未返回图片结果');
}

async function testModel(rawSource, modelId, capability = 'text') {
  const testedAt = new Date().toISOString();

  if (capability === 'image') {
    await invokeImage(rawSource, modelId, '请生成一张极简蓝色圆形图标，白色背景。');
    return {
      success: true,
      capability,
      message: '图片模型测试成功',
      testedAt
    };
  }

  await invokeText(rawSource, modelId, '你是一个测试助手。', '请仅回复“ok”。', { reasoningMode: 'normal' });
  return {
    success: true,
    capability,
    message: '文本模型测试成功',
    testedAt
  };
}

module.exports = {
  PROTOCOLS,
  DEFAULT_BASE_URLS,
  DEFAULT_ANTHROPIC_VERSION,
  normalizeProtocol,
  normalizeBaseUrl,
  normalizeCapabilities,
  normalizeModel,
  normalizeSource,
  defaultSourceName,
  getResolvedApiKey,
  toPublicSource,
  discoverModels,
  testConnection,
  testModel,
  invokeText,
  invokeImage,
  isLikelyAuthError
};
