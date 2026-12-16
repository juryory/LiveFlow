const { settingsStore } = require('./settingsStore');
const {
  PROTOCOLS,
  normalizeCapabilities,
  normalizeModel,
  normalizeSource,
  toPublicSource,
  invokeText,
  invokeImage
} = require('./aiProviderAdapters');

const SETTINGS_SCHEMA_VERSION = 2;
const MODEL_SOURCES_KEY = 'MODEL_SOURCES_JSON';
const TASK_BINDINGS_KEY = 'TASK_MODEL_BINDINGS_JSON';

const TASK_DEFINITIONS = [
  { key: 'summary', label: '分段总结', capability: 'text' },
  { key: 'timeline', label: '时间轴', capability: 'text' },
  { key: 'clips', label: '短视频打点', capability: 'text' },
  { key: 'cutUnits', label: '直播拆条 · 观点提取与完整度评级', capability: 'text' },
  { key: 'cutScan', label: '直播拆条 · 智能海选', capability: 'text' },
  { key: 'cutRank', label: '直播拆条 · 全局评审', capability: 'text' },
  { key: 'cutEdit', label: '直播拆条 · 逐条精剪', capability: 'text' },
  { key: 'smartCut', label: '直播智能拆条', capability: 'text' },
  { key: 'article', label: '公众号文章1', capability: 'text' },
  { key: 'article2', label: '公众号文章2', capability: 'text' },
  { key: 'imageArticle', label: '生图文章', capability: 'text' },
  { key: 'htmlArticle', label: 'HTML长图', capability: 'text' },
  { key: 'cover', label: '配图生成', capability: 'image' }
];

function safeParseJson(value, fallback) {
  if (!value) return fallback;

  try {
    return JSON.parse(value);
  } catch (err) {
    return fallback;
  }
}

function getTaskDefinition(taskKey) {
  return TASK_DEFINITIONS.find((item) => item.key === taskKey) || null;
}

function modelSupportsReasoning(model) {
  return Boolean(model?.supportsReasoning);
}

function sanitizeTaskBindings(inputBindings, sources) {
  const sourceMap = new Map((sources || []).map((source) => [source.id, source]));
  const normalized = {};

  for (const task of TASK_DEFINITIONS) {
    const binding = inputBindings?.[task.key];
    if (!(binding && binding.sourceId && binding.modelId)) {
      normalized[task.key] = null;
      continue;
    }

    const source = sourceMap.get(String(binding.sourceId));
    const model = source?.models?.find((item) => item.id === String(binding.modelId));
    const reasoningMode = task.capability === 'text' && modelSupportsReasoning(model)
      ? String(binding.reasoningMode || 'normal')
      : 'normal';

    normalized[task.key] = {
      sourceId: String(binding.sourceId),
      modelId: String(binding.modelId),
      reasoningMode
    };
  }

  if (!normalized.article2 && normalized.article) {
    normalized.article2 = { ...normalized.article };
  }

  return normalized;
}

function createMigratedSource(prefix, taskKeys, capability, legacyCredentialKey) {
  const provider = settingsStore.get(`${prefix}_PROVIDER`, '');
  const modelName = settingsStore.get(`${prefix}_NAME`, '');
  const baseUrl = settingsStore.get(`${prefix}_BASE_URL`, '');

  if (!provider || !modelName || !baseUrl) {
    return null;
  }

  const sourceId = `${prefix.toLowerCase()}-source`;
  const source = normalizeSource({
    id: sourceId,
    name: `${prefix} · ${modelName}`,
    protocol: PROTOCOLS.OPENAI,
    baseUrl,
    apiKey: '',
    advanced: {
      legacyProvider: provider,
      legacyCredentialKey
    },
    models: [
      normalizeModel({
        id: modelName,
        label: modelName,
        capabilities: [capability],
        detectionSource: 'migration',
        manualOverride: false,
        lastTest: {
          success: true,
          message: '由旧版模型配置自动迁移',
          testedAt: new Date().toISOString()
        }
      })
    ],
    lastConnectionTest: {
      success: true,
      message: '由旧版模型配置自动迁移',
      testedAt: new Date().toISOString()
    }
  });

  const bindings = {};
  for (const taskKey of taskKeys) {
    bindings[taskKey] = {
      sourceId,
      modelId: modelName
    };
  }

  return { source, bindings };
}

function getLegacyCredentialKey(prefix) {
  const provider = settingsStore.get(`${prefix}_PROVIDER`, 'tencent');
  return provider === 'aliyun' ? 'ALIYUN_API_KEY' : 'TENCENT_SECRET_ID';
}

function migrateLegacySettings() {
  const schemaVersion = Number(settingsStore.get('SETTINGS_SCHEMA_VERSION', 0)) || 0;
  const existingSourcesRaw = settingsStore.get(MODEL_SOURCES_KEY, '');
  const existingBindingsRaw = settingsStore.get(TASK_BINDINGS_KEY, '');

  if (schemaVersion >= SETTINGS_SCHEMA_VERSION && existingSourcesRaw && existingBindingsRaw) {
    return;
  }

  if (existingSourcesRaw && existingBindingsRaw) {
    settingsStore.set('SETTINGS_SCHEMA_VERSION', SETTINGS_SCHEMA_VERSION);
    return;
  }

  const migrated = [
    createMigratedSource('MODEL_A', ['summary', 'timeline', 'clips'], 'text', getLegacyCredentialKey('MODEL_A')),
    createMigratedSource('MODEL_B', ['article', 'article2', 'imageArticle'], 'text', getLegacyCredentialKey('MODEL_B')),
    createMigratedSource('MODEL_C', ['cover'], 'image', getLegacyCredentialKey('MODEL_C'))
  ].filter(Boolean);

  const sources = migrated.map((item) => item.source);
  const bindings = migrated.reduce((acc, item) => ({ ...acc, ...item.bindings }), {});

  settingsStore.setMany({
    SETTINGS_SCHEMA_VERSION: SETTINGS_SCHEMA_VERSION,
    [MODEL_SOURCES_KEY]: JSON.stringify(sources),
    [TASK_BINDINGS_KEY]: JSON.stringify(bindings)
  });
}

function getModelSources({ publicView = false } = {}) {
  migrateLegacySettings();

  const sources = safeParseJson(settingsStore.get(MODEL_SOURCES_KEY, '[]'), [])
    .map((source) => normalizeSource(source))
    .filter((source, index, list) => source.id && list.findIndex((item) => item.id === source.id) === index);

  if (publicView) {
    return sources.map((source) => toPublicSource(source));
  }

  return sources;
}

function saveModelSources(sources) {
  const existingSources = new Map(getModelSources().map((item) => [item.id, item]));
  const normalized = (Array.isArray(sources) ? sources : [])
    .map((source) => normalizeSource(source, existingSources.get(source?.id)))
    .filter((source, index, list) => source.id && list.findIndex((item) => item.id === source.id) === index);

  settingsStore.setMany({
    SETTINGS_SCHEMA_VERSION: SETTINGS_SCHEMA_VERSION,
    [MODEL_SOURCES_KEY]: JSON.stringify(normalized)
  });

  return normalized;
}

function getTaskBindings() {
  migrateLegacySettings();
  const raw = safeParseJson(settingsStore.get(TASK_BINDINGS_KEY, '{}'), {});
  return sanitizeTaskBindings(raw, getModelSources());
}

function saveTaskBindings(bindings) {
  const input = bindings && typeof bindings === 'object' ? bindings : {};
  const normalized = sanitizeTaskBindings(input, getModelSources());

  settingsStore.setMany({
    SETTINGS_SCHEMA_VERSION: SETTINGS_SCHEMA_VERSION,
    [TASK_BINDINGS_KEY]: JSON.stringify(normalized)
  });

  return normalized;
}

function getTaskModel(taskKey) {
  require('../app/canvas/managed').requireActive();
  const taskDefinition = getTaskDefinition(taskKey);
  if (!taskDefinition) {
    throw new Error(`未知任务: ${taskKey}`);
  }

  const bindings = getTaskBindings();
  const binding = bindings[taskKey] || (taskKey==='cutUnits' && bindings.cutScan) || (['cutUnits','cutScan','cutRank','cutEdit'].includes(taskKey) ? bindings.smartCut || bindings.clips || bindings.summary : taskKey === 'smartCut' ? bindings.summary : null);
  if (!binding) {
    throw new Error(`${taskDefinition.label}未绑定模型`);
  }

  const sources = getModelSources();
  const source = sources.find((item) => item.id === binding.sourceId);
  if (!source) {
    throw new Error(`${taskDefinition.label}绑定的模型源不存在`);
  }

  const model = source.models.find((item) => item.id === binding.modelId);
  if (!model) {
    throw new Error(`${taskDefinition.label}绑定的模型不存在`);
  }

  if (!normalizeCapabilities(model.capabilities).includes(taskDefinition.capability)) {
    throw new Error(`${taskDefinition.label}绑定的模型能力不匹配`);
  }

  return {
    ...source,
    sourceId: source.id,
    sourceName: source.name,
    model: model.id,
    modelId: model.id,
    modelLabel: model.label,
    capabilities: normalizeCapabilities(model.capabilities),
    lastTest: model.lastTest || null,
    supportsReasoning: modelSupportsReasoning(model),
    listed:model.listed,limits:require('./model-controls').effectiveLimits(model.limits),
    reasoningMode: model.limits?.reasoning || String(binding.reasoningMode || 'normal')
  };
}

function validateWorkflowTaskModels() {
  const errors = [];

  for (const task of TASK_DEFINITIONS) {
    if (['cutUnits','cutScan','cutRank','cutEdit','smartCut'].includes(task.key)) continue;
    try {
      getTaskModel(task.key);
    } catch (err) {
      errors.push(err.message);
    }
  }

  return errors;
}

async function invokeTaskText(taskKey, prompt, content, options = {}) {
  const model = getTaskModel(taskKey);
  const controls=require('./model-controls');
  return controls.run(model,'text',options.taskId,m=>invokeText(m,m.modelId,prompt,content,{
    reasoningMode:m.reasoningMode||'normal',...options,explicitMode:!!m.limits?.reasoning,
    maxTokens:controls.outputBudget(m,options.maxTokens||require('./index').ai.maxTokens,prompt+content),
    timeoutMs:m.limits?.timeout*1000
  }));
}

async function invokeTaskImage(taskKey, prompt, options = {}) {
  const model = getTaskModel(taskKey);
  return require('./model-controls').run(model,'image',options.taskId,m=>invokeImage(m,m.modelId,prompt,{...options,timeoutMs:m.limits?.timeout*1000}));
}

module.exports = {
  SETTINGS_SCHEMA_VERSION,
  MODEL_SOURCES_KEY,
  TASK_BINDINGS_KEY,
  TASK_DEFINITIONS,
  migrateLegacySettings,
  getModelSources,
  saveModelSources,
  getTaskBindings,
  saveTaskBindings,
  getTaskDefinition,
  getTaskModel,
  validateWorkflowTaskModels,
  invokeTaskText,
  invokeTaskImage
};
