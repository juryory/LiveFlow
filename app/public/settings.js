const SCALAR_SETTING_KEYS = [
  'FFMPEG_PATH', 'YTDLP_PATH', 'CHROME_PATH', 'PORT',
  'SETTINGS_ACCESS_PASSWORD',
  'TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY', 'TENCENT_REGION',
  'COS_BUCKET', 'COS_REGION',
  'ASR_ENGINE_MODEL_TYPE', 'ASR_REQ_TIMEOUT_SEC', 'ASR_POLL_INTERVAL_MS', 'ASR_MAX_WAIT_MS',
  'MODEL_A_PROVIDER', 'MODEL_A_NAME', 'MODEL_A_BASE_URL',
  'MODEL_B_PROVIDER', 'MODEL_B_NAME', 'MODEL_B_BASE_URL',
  'MODEL_C_PROVIDER', 'MODEL_C_NAME', 'MODEL_C_BASE_URL',
  'ALIYUN_API_KEY', 'ALIYUN_BASE_URL',
  'SRT_SEGMENT_MINUTES', 'SRT_OVERLAP_MINUTES',
  'AI_TEMPERATURE', 'AI_TOP_P', 'AI_MAX_TOKENS', 'AI_RETRY_COUNT', 'AI_RETRY_DELAY', 'AI_SUMMARY_CONCURRENCY', 'AI_IMAGE_TIMEOUT_MS',
  'IMAGE_SIZE_COVER', 'IMAGE_SIZE_IMAGE_ARTICLE',
  'AUDIO_DENOISE_ENGINE', 'AUDIO_DENOISE_MIX', 'AUDIO_HIGHPASS', 'AUDIO_LOWPASS',
  'RNNOISE_MODEL_PATH', 'DEEPFILTER_BIN', 'DEEPFILTER_ATTEN_LIMIT', 'DEEPFILTER_TIMEOUT_MS', 'DEEPFILTER_CHUNKS'
];

const SECRET_KEYS = new Set(['TENCENT_SECRET_KEY', 'ALIYUN_API_KEY', 'SETTINGS_ACCESS_PASSWORD']);

const TASK_DEFINITIONS = [
  { key: 'summary', label: '分段总结', capability: 'text' },
  { key: 'timeline', label: '时间轴', capability: 'text' },
  { key: 'clips', label: '短视频打点', capability: 'text' },
  { key: 'article', label: '公众号文章1', capability: 'text' },
  { key: 'article2', label: '公众号文章2', capability: 'text' },
  { key: 'imageArticle', label: '生图文章', capability: 'text' },
  { key: 'htmlArticle', label: 'HTML长图', capability: 'text' },
  { key: 'cover', label: '配图生成', capability: 'image' }
];

const PROTOCOL_OPTIONS = [
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'gemini', label: 'Gemini' }
];

const state = {
  modelSources: [],
  taskBindings: {}
};

let browserTargetId = null;
let browserParent = null;
const TOOL_PATH_INPUT_IDS = ['FFMPEG_PATH', 'YTDLP_PATH', 'DEEPFILTER_BIN', 'CHROME_PATH'];

const TOOL_TEST_MAP = {
  ffmpeg: { inputId: 'FFMPEG_PATH', resultId: 'test-ffmpeg-result', endpoint: '/api/settings/test-ffmpeg' },
  ytdlp: { inputId: 'YTDLP_PATH', resultId: 'test-ytdlp-result', endpoint: '/api/settings/test-ytdlp' },
  deepfilter: { inputId: 'DEEPFILTER_BIN', resultId: 'test-deepfilter-result', endpoint: '/api/settings/test-deepfilter' },
  chrome: { inputId: 'CHROME_PATH', resultId: 'test-chrome-result', endpoint: '/api/settings/test-chrome' }
};

// 模型源默认折叠；只记忆用户主动展开过的源（按 sourceId 持久化到 localStorage）
const EXPANDED_SOURCES_KEY = 'liveflow_expanded_sources';

function loadExpandedSources() {
  try {
    const raw = localStorage.getItem(EXPANDED_SOURCES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) return new Set(arr.map(String));
  } catch (_) { /* ignore */ }
  return new Set();
}

const expandedSources = loadExpandedSources();

function saveExpandedSources() {
  try {
    localStorage.setItem(EXPANDED_SOURCES_KEY, JSON.stringify([...expandedSources]));
  } catch (_) { /* ignore */ }
}

// 未被记录为展开的模型源一律默认折叠
function isSourceCollapsed(sourceId) {
  return !expandedSources.has(String(sourceId));
}

function toggleSourceCollapse(sourceId) {
  const id = String(sourceId);
  if (expandedSources.has(id)) {
    expandedSources.delete(id);
  } else {
    expandedSources.add(id);
  }
  saveExpandedSources();
  renderModelSources();
}

function setAllSourcesCollapsed(collapsed) {
  expandedSources.clear();
  if (!collapsed) {
    state.modelSources.forEach((source) => expandedSources.add(String(source.id)));
  }
  saveExpandedSources();
  renderModelSources();
}

function expandAllSources() {
  setAllSourcesCollapsed(false);
}

function collapseAllSources() {
  setAllSourcesCollapsed(true);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function genId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatTimestamp(value) {
  if (!value) return '未测试';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未测试';
  return date.toLocaleString('zh-CN');
}

function normalizeCapabilities(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (!value) return ['text'];
  return String(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function capabilityValueOf(model) {
  const caps = normalizeCapabilities(model.capabilities);
  if (caps.includes('text') && caps.includes('image')) return 'text,image';
  if (caps.includes('image')) return 'image';
  return 'text';
}

function supportsReasoning(model) {
  return Boolean(model?.supportsReasoning);
}

function setResult(elementId, type, message) {
  const element = document.getElementById(elementId);
  if (!element) return;
  element.className = `test-result ${type}`;
  element.textContent = message;
  element.style.display = 'block';
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();

  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = { success: response.ok, error: text };
    }
  }

  if (!response.ok || data.success === false) {
    if (response.status === 401) {
      window.location.href = '/settings-login.html';
      throw new Error('Settings login expired. Please sign in again.');
    }
    throw new Error(data.error || text || `Request failed (${response.status})`);
  }

  return data;
}

function defaultBaseUrl(protocol) {
  if (protocol === 'anthropic') return 'https://api.anthropic.com/v1';
  if (protocol === 'gemini') return 'https://generativelanguage.googleapis.com/v1beta';
  return 'https://api.openai.com/v1';
}

function detectPickerMode() {
  return typeof window.liveflowDesktop?.pickExecutable === 'function' ? 'system' : 'web';
}

function renderFilePickerMode() {
  const element = document.getElementById('file-picker-mode');
  if (!element) return;
  element.textContent = detectPickerMode() === 'system'
    ? '当前路径选择：系统文件对话框'
    : '当前路径选择：Web 路径选择器';
}

function fillScalarSettings(settings) {
  for (const key of SCALAR_SETTING_KEYS) {
    const element = document.getElementById(key);
    if (!element) continue;
    const value = settings[key] || '';

    if (SECRET_KEYS.has(key)) {
      element.value = '';
      element.placeholder = value === '__SET__' ? '已设置，留空则不修改' : '未设置';
    } else {
      element.value = value;
    }
  }
}

function ensureSourceShape(source) {
  return {
    id: source.id || genId('source'),
    name: source.name || '',
    protocol: source.protocol || 'openai-compatible',
    baseUrl: source.baseUrl || defaultBaseUrl(source.protocol || 'openai-compatible'),
    apiKey: source.apiKey || '',
    advanced: {
      ...(source.advanced || {}),
      proxyUrl: source.advanced?.proxyUrl || ''
    },
    models: Array.isArray(source.models) ? source.models.map((model) => ({
      id: model.id || '',
      label: model.label || model.id || '',
      capabilities: normalizeCapabilities(model.capabilities),
      supportsReasoning: Boolean(model.supportsReasoning),
      detectionSource: model.detectionSource || 'manual',
      manualOverride: Boolean(model.manualOverride),
      lastTest: model.lastTest || null
    })) : [],
    lastConnectionTest: source.lastConnectionTest || null
  };
}

function getApiKeyInputValue(source) {
  if (!source) return '';
  return source.apiKey && source.apiKey !== '__SET__' ? source.apiKey : '';
}

function getApiKeyPlaceholder(source) {
  if (!source) return '请输入 API Key';
  if (source.apiKey === '__SET__') return '已设置，留空则不修改';
  if (source.apiKey) return '已填写，保存后将自动隐藏';
  return '请输入 API Key';
}

function getSourceById(sourceId) {
  return state.modelSources.find((source) => source.id === sourceId);
}

function getModelById(source, modelId) {
  return source.models.find((model) => model.id === modelId);
}

function sourceHasCredential(source) {
  return Boolean(
    (source.apiKey && source.apiKey !== '') ||
    source.apiKey === '__SET__' ||
    source.advanced?.legacyCredentialKey
  );
}

function testMatchesCapability(model, capability) {
  if (!model?.lastTest?.success) return false;
  const testedCapability = String(model.lastTest.capability || '').trim().toLowerCase();
  if (!testedCapability) return capability === 'text';
  if (testedCapability === 'text,image') {
    return capability === 'text' || capability === 'image';
  }
  return testedCapability === capability;
}

function getAvailableModelsForTask(taskKey) {
  const task = TASK_DEFINITIONS.find((item) => item.key === taskKey);
  if (!task) return [];

  const result = [];
  for (const source of state.modelSources) {
    for (const model of source.models) {
      if (!normalizeCapabilities(model.capabilities).includes(task.capability)) continue;
      if (!testMatchesCapability(model, task.capability)) continue;
      result.push({
        sourceId: source.id,
        modelId: model.id,
        label: `${source.name || source.protocol} / ${model.label || model.id}`,
        supportsReasoning: supportsReasoning(model)
      });
    }
  }
  return result;
}

function getBoundModelForTask(taskKey) {
  const binding = state.taskBindings[taskKey];
  if (!binding?.sourceId || !binding?.modelId) return null;
  const source = getSourceById(binding.sourceId);
  return source ? getModelById(source, binding.modelId) : null;
}

function taskReasoningAvailable(taskKey) {
  const task = TASK_DEFINITIONS.find((item) => item.key === taskKey);
  if (!task || task.capability !== 'text') return false;
  return supportsReasoning(getBoundModelForTask(taskKey));
}

function normalizeReasoningBindings() {
  for (const task of TASK_DEFINITIONS) {
    const binding = state.taskBindings[task.key];
    if (!binding || task.capability !== 'text') continue;
    if (!taskReasoningAvailable(task.key)) {
      binding.reasoningMode = 'normal';
    } else if (!binding.reasoningMode) {
      binding.reasoningMode = 'normal';
    }
  }
}

function renderTaskBindings() {
  const container = document.getElementById('task-bindings');
  if (!container) return;
  normalizeReasoningBindings();

  container.innerHTML = TASK_DEFINITIONS.map((task) => {
    const currentBinding = state.taskBindings[task.key];
    const options = getAvailableModelsForTask(task.key);

    if (currentBinding) {
      const currentSource = getSourceById(currentBinding.sourceId);
      const currentModel = currentSource ? getModelById(currentSource, currentBinding.modelId) : null;
      const currentValue = `${currentBinding.sourceId}::${currentBinding.modelId}`;
      if (currentSource && currentModel && !options.some((option) => `${option.sourceId}::${option.modelId}` === currentValue)) {
        options.unshift({
          sourceId: currentBinding.sourceId,
          modelId: currentBinding.modelId,
          label: `${currentSource.name || currentSource.protocol} / ${currentModel.label || currentModel.id}（当前绑定，未验证）`
        });
      }
    }

    const optionsHtml = ['<option value="">请选择模型</option>']
      .concat(options.map((option) => {
        const value = `${option.sourceId}::${option.modelId}`;
        const selected = currentBinding && currentBinding.sourceId === option.sourceId && currentBinding.modelId === option.modelId ? 'selected' : '';
        const reasoningTag = task.capability === 'text' && option.supportsReasoning ? ' [Deep]' : '';
        return `<option value="${escapeHtml(value)}" ${selected}>${escapeHtml(`${option.label}${reasoningTag}`)}</option>`;
      }))
      .join('');

    const reasoningEnabled = taskReasoningAvailable(task.key);
    const reasoningValue = reasoningEnabled ? (currentBinding?.reasoningMode || 'normal') : 'normal';

    return `
      <div class="binding-row">
        <div>
          <div class="binding-title">${escapeHtml(task.label)}</div>
          <div class="binding-subtitle">需要${task.capability === 'image' ? '图片' : '文本'}能力</div>
        </div>
        <div class="form-row" style="grid-template-columns: minmax(0, 1fr) 160px;">
          <div class="form-group" style="margin-bottom:0;">
            <select onchange="updateTaskBinding('${escapeHtml(task.key)}', this.value)">
              ${optionsHtml}
            </select>
          </div>
          ${task.capability === 'text' ? `
            <div class="form-group" style="margin-bottom:0;">
              <select onchange="updateTaskReasoningMode('${escapeHtml(task.key)}', this.value)" ${reasoningEnabled ? '' : 'disabled'}>
                <option value="normal" ${reasoningValue === 'normal' ? 'selected' : ''}>标准模式</option>
                <option value="deep" ${reasoningValue === 'deep' ? 'selected' : ''}>深度思考</option>
              </select>
              <div class="hint">${reasoningEnabled ? '当前所选模型支持深度思考。' : '仅对标记为支持深度思考的文本模型开放。'}</div>
            </div>
          ` : '<div></div>'}
        </div>
      </div>
    `;
  }).join('');
}

function renderModelSources() {
  const container = document.getElementById('model-sources');
  if (!container) return;

  if (state.modelSources.length === 0) {
    container.innerHTML = '<div class="empty-box">还没有模型源，点击“新增模型源”开始配置。</div>';
    renderTaskBindings();
    return;
  }

  container.innerHTML = state.modelSources.map((source) => {
    const protocolOptions = PROTOCOL_OPTIONS.map((option) => `<option value="${option.value}" ${source.protocol === option.value ? 'selected' : ''}>${option.label}</option>`).join('');

    const modelsHtml = source.models.length > 0
      ? source.models.map((model) => {
          const testBadgeClass = model.lastTest?.success ? 'success' : (model.lastTest ? 'error' : '');
          const testBadgeLabel = model.lastTest
            ? `${model.lastTest.success ? '已测试' : '测试失败'} · ${formatTimestamp(model.lastTest.testedAt)}`
            : '未测试';

          return `
            <div class="model-item">
              <div class="model-grid">
                <div class="form-group" style="margin-bottom:0;">
                  <label>显示名称</label>
                  <input type="text" value="${escapeHtml(model.label || '')}" onchange="updateModelField('${escapeHtml(source.id)}','${escapeHtml(model.id)}','label', this.value)">
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label>模型 ID</label>
                  <input type="text" value="${escapeHtml(model.id || '')}" onchange="updateModelId('${escapeHtml(source.id)}','${escapeHtml(model.id)}', this.value)">
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label>能力</label>
                  <select onchange="updateModelCapabilities('${escapeHtml(source.id)}','${escapeHtml(model.id)}', this.value)">
                    <option value="text" ${capabilityValueOf(model) === 'text' ? 'selected' : ''}>文本</option>
                    <option value="image" ${capabilityValueOf(model) === 'image' ? 'selected' : ''}>图片</option>
                    <option value="text,image" ${capabilityValueOf(model) === 'text,image' ? 'selected' : ''}>文本 + 图片</option>
                  </select>
                </div>
                <div class="form-group" style="margin-bottom:0;">
                  <label>深度思考</label>
                  <select onchange="updateModelReasoningSupport('${escapeHtml(source.id)}','${escapeHtml(model.id)}', this.value)">
                    <option value="false" ${supportsReasoning(model) ? '' : 'selected'}>不支持</option>
                    <option value="true" ${supportsReasoning(model) ? 'selected' : ''}>支持</option>
                  </select>
                </div>
                <div class="inline-actions">
                  <button class="btn secondary btn-sm" type="button" onclick="runModelTest('${escapeHtml(source.id)}','${escapeHtml(model.id)}')">测试模型</button>
                  <button class="btn secondary btn-sm" type="button" onclick="removeModel('${escapeHtml(source.id)}','${escapeHtml(model.id)}')">删除</button>
                </div>
              </div>
              <div class="badge-row">
                <span class="badge ${testBadgeClass}">${escapeHtml(testBadgeLabel)}</span>
                <span class="badge">识别来源：${escapeHtml(model.detectionSource || 'manual')}</span>
                <span class="badge">${model.manualOverride ? '已人工修正' : '自动识别'}</span>
                ${supportsReasoning(model) ? '<span class="badge success">支持深度思考</span>' : '<span class="badge">不支持深度思考</span>'}
              </div>
            </div>
          `;
        }).join('')
      : '<div class="empty-box">还没有模型，先点击“获取模型”或“手动添加模型”。</div>';

    const collapsed = isSourceCollapsed(source.id);

    return `
      <div class="source-card${collapsed ? ' collapsed' : ''}">
        <div class="source-head">
          <div class="source-head-main" onclick="toggleSourceCollapse('${escapeHtml(source.id)}')" title="${collapsed ? '展开' : '折叠'}">
            <button class="collapse-toggle" type="button" aria-label="${collapsed ? '展开' : '折叠'}" onclick="event.stopPropagation();toggleSourceCollapse('${escapeHtml(source.id)}')">▾</button>
            <div>
              <div class="source-title">${escapeHtml(source.name || source.protocol)}<span class="model-count">${source.models.length} 个模型</span></div>
              <div class="source-meta">${source.lastConnectionTest ? escapeHtml(`${source.lastConnectionTest.success ? '连接成功' : '连接失败'} · ${formatTimestamp(source.lastConnectionTest.testedAt)}`) : '未测试连接'}</div>
            </div>
          </div>
          <div class="inline-actions">
            <button class="btn secondary btn-sm" type="button" onclick="testModelSource('${escapeHtml(source.id)}')">测试连接</button>
            <button class="btn secondary btn-sm" type="button" onclick="discoverSourceModels('${escapeHtml(source.id)}')">获取模型</button>
            <button class="btn secondary btn-sm" type="button" onclick="addManualModel('${escapeHtml(source.id)}')">手动添加模型</button>
            <button class="btn danger btn-sm" type="button" onclick="removeModelSource('${escapeHtml(source.id)}')">删除</button>
          </div>
        </div>

        <div class="source-body"${collapsed ? ' hidden' : ''}>
        <div class="form-row">
          <div class="form-group">
            <label>模型源名称</label>
            <input type="text" value="${escapeHtml(source.name || '')}" onchange="updateSourceField('${escapeHtml(source.id)}','name', this.value)" placeholder="可选，默认自动命名">
          </div>
          <div class="form-group">
            <label>API 形式</label>
            <select onchange="updateSourceProtocol('${escapeHtml(source.id)}', this.value)">${protocolOptions}</select>
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label>API 链接</label>
            <input type="text" value="${escapeHtml(source.baseUrl || '')}" onchange="updateSourceField('${escapeHtml(source.id)}','baseUrl', this.value)">
          </div>
          <div class="form-group">
            <label>API Key</label>
            <input type="password" value="${escapeHtml(getApiKeyInputValue(source))}" onchange="updateSourceApiKey('${escapeHtml(source.id)}', this.value)" placeholder="${escapeHtml(getApiKeyPlaceholder(source))}">
          </div>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label>Proxy URL</label>
            <input type="text" value="${escapeHtml(source.advanced?.proxyUrl || '')}" onchange="updateSourceAdvancedField('${escapeHtml(source.id)}','proxyUrl', this.value)" placeholder="http://127.0.0.1:7890">
            <div class="hint">Only this source will use the proxy. Leave blank for direct access.</div>
          </div>
          <div></div>
        </div>

        ${source.advanced?.legacyCredentialKey && source.apiKey !== '__SET__' ? `<div class="legacy-note">该模型源当前仍在复用旧版凭证字段：${escapeHtml(source.advanced.legacyCredentialKey)}</div>` : ''}
        ${source.protocol !== 'openai-compatible' ? `<div class="legacy-note">当前使用 ${escapeHtml(source.protocol)} 协议适配。</div>` : ''}
        <div class="test-result ${source.lastConnectionTest ? (source.lastConnectionTest.success ? 'success' : 'error') : ''}" style="${source.lastConnectionTest ? 'display:block;' : 'display:none;'}" id="source-test-${escapeHtml(source.id)}">${source.lastConnectionTest ? escapeHtml(source.lastConnectionTest.message || '') : ''}</div>
        <div class="model-list">${modelsHtml}</div>
        </div>
      </div>
    `;
  }).join('');

  renderTaskBindings();
}

function addModelSource() {
  const source = ensureSourceShape({
    id: genId('source'),
    protocol: 'openai-compatible',
    baseUrl: defaultBaseUrl('openai-compatible'),
    models: []
  });
  state.modelSources.push(source);
  // 新增的模型源默认展开，方便立即填写
  expandedSources.add(String(source.id));
  saveExpandedSources();
  renderModelSources();
}

function removeModelSource(sourceId) {
  state.modelSources = state.modelSources.filter((source) => source.id !== sourceId);
  for (const taskKey of Object.keys(state.taskBindings)) {
    if (state.taskBindings[taskKey]?.sourceId === sourceId) {
      state.taskBindings[taskKey] = null;
    }
  }
  renderModelSources();
}

function updateSourceField(sourceId, field, value) {
  const source = getSourceById(sourceId);
  if (!source) return;
  source[field] = value;
  if (field === 'name') renderModelSources();
}

function updateSourceProtocol(sourceId, protocol) {
  const source = getSourceById(sourceId);
  if (!source) return;
  source.protocol = protocol;
  if (!source.baseUrl) {
    source.baseUrl = defaultBaseUrl(protocol);
  }
  renderModelSources();
}

function updateSourceApiKey(sourceId, value) {
  const source = getSourceById(sourceId);
  if (!source) return;
  source.apiKey = value;
}

function updateSourceAdvancedField(sourceId, field, value) {
  const source = getSourceById(sourceId);
  if (!source) return;
  source.advanced = {
    ...(source.advanced || {}),
    [field]: value
  };
}

function mergeModels(existingModels, incomingModels) {
  const merged = new Map(existingModels.map((model) => [model.id, model]));
  for (const incoming of incomingModels) {
    const existing = merged.get(incoming.id);
    merged.set(incoming.id, {
      ...existing,
      ...incoming,
      capabilities: existing?.manualOverride ? existing.capabilities : normalizeCapabilities(incoming.capabilities),
      supportsReasoning: existing?.manualOverride
        ? Boolean(existing.supportsReasoning)
        : Boolean(incoming.supportsReasoning ?? existing?.supportsReasoning),
      manualOverride: Boolean(existing?.manualOverride || incoming.manualOverride),
      lastTest: existing?.lastTest || incoming.lastTest || null
    });
  }
  return Array.from(merged.values());
}

async function testModelSource(sourceId) {
  const source = getSourceById(sourceId);
  if (!source) return;
  if (!source.baseUrl) {
    setResult(`source-test-${sourceId}`, 'error', '请先填写 API 链接');
    return;
  }
  if (!sourceHasCredential(source)) {
    setResult(`source-test-${sourceId}`, 'error', '请先填写 API Key');
    return;
  }
  setResult(`source-test-${sourceId}`, 'info', '正在测试连接...');

  try {
    const data = await requestJson('/api/settings/test-model-source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source })
    });
    source.lastConnectionTest = { success: true, testedAt: data.testedAt, message: data.message };
    renderModelSources();
    setResult(`source-test-${sourceId}`, 'success', `${data.message}（${formatTimestamp(data.testedAt)}）`);
  } catch (err) {
    source.lastConnectionTest = { success: false, testedAt: new Date().toISOString(), message: err.message };
    renderModelSources();
    setResult(`source-test-${sourceId}`, 'error', err.message);
  }
}

async function discoverSourceModels(sourceId) {
  const source = getSourceById(sourceId);
  if (!source) return;
  if (!source.baseUrl) {
    setResult(`source-test-${sourceId}`, 'error', '请先填写 API 链接');
    return;
  }
  if (!sourceHasCredential(source)) {
    setResult(`source-test-${sourceId}`, 'error', '请先填写 API Key');
    return;
  }
  setResult(`source-test-${sourceId}`, 'info', '正在获取模型列表...');

  try {
    const data = await requestJson('/api/settings/discover-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source })
    });
    source.models = mergeModels(source.models, data.models || []);
    source.lastConnectionTest = { success: true, testedAt: new Date().toISOString(), message: `已获取 ${source.models.length} 个模型` };
    renderModelSources();
    setResult(`source-test-${sourceId}`, 'success', `获取成功，共 ${source.models.length} 个模型`);
  } catch (err) {
    setResult(`source-test-${sourceId}`, 'error', err.message);
  }
}

function addManualModel(sourceId) {
  const source = getSourceById(sourceId);
  if (!source) return;
  const modelId = (window.prompt('请输入模型 ID') || '').trim();
  if (!modelId) return;
  const label = (window.prompt('请输入显示名称', modelId) || modelId).trim() || modelId;
  const capabilityInput = (window.prompt('请输入能力：text / image / text,image', 'text') || 'text').trim();
  const supportsReasoningInput = window.confirm('该模型是否支持深度思考？');
  const existing = getModelById(source, modelId);

  if (existing) {
    existing.label = label;
    existing.capabilities = normalizeCapabilities(capabilityInput);
    existing.supportsReasoning = supportsReasoningInput;
    existing.manualOverride = true;
  } else {
    source.models.push({
      id: modelId,
      label,
      capabilities: normalizeCapabilities(capabilityInput),
      supportsReasoning: supportsReasoningInput,
      detectionSource: 'manual',
      manualOverride: true,
      lastTest: null
    });
  }

  renderModelSources();
}

function updateModelField(sourceId, modelId, field, value) {
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, modelId) : null;
  if (!model) return;
  model[field] = value;
  if (field === 'label') renderModelSources();
}

function updateModelId(sourceId, oldModelId, newModelId) {
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, oldModelId) : null;
  if (!model) return;
  const nextId = String(newModelId || '').trim();
  if (!nextId) return;
  model.id = nextId;
  for (const taskKey of Object.keys(state.taskBindings)) {
    const binding = state.taskBindings[taskKey];
    if (binding?.sourceId === sourceId && binding.modelId === oldModelId) {
      binding.modelId = nextId;
    }
  }
  renderModelSources();
}

function updateModelCapabilities(sourceId, modelId, value) {
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, modelId) : null;
  if (!model) return;
  model.capabilities = normalizeCapabilities(value);
  model.manualOverride = true;
  renderModelSources();
}

function updateModelReasoningSupport(sourceId, modelId, value) {
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, modelId) : null;
  if (!model) return;
  model.supportsReasoning = value === 'true';
  model.manualOverride = true;

  if (!model.supportsReasoning) {
    for (const taskKey of Object.keys(state.taskBindings)) {
      const binding = state.taskBindings[taskKey];
      if (binding?.sourceId === sourceId && binding.modelId === modelId) {
        binding.reasoningMode = 'normal';
      }
    }
  }

  renderModelSources();
}

function removeModel(sourceId, modelId) {
  const source = getSourceById(sourceId);
  if (!source) return;
  source.models = source.models.filter((model) => model.id !== modelId);
  for (const taskKey of Object.keys(state.taskBindings)) {
    const binding = state.taskBindings[taskKey];
    if (binding?.sourceId === sourceId && binding.modelId === modelId) {
      state.taskBindings[taskKey] = null;
    }
  }
  renderModelSources();
}

async function runModelTest(sourceId, modelId) {
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, modelId) : null;
  if (!source || !model) return;
  if (!source.baseUrl) {
    setResult(`source-test-${sourceId}`, 'error', '?????? API ???');
    return;
  }
  if (!sourceHasCredential(source)) {
    setResult(`source-test-${sourceId}`, 'error', '?????? API Key');
    return;
  }

  const capabilities = normalizeCapabilities(model.capabilities);
  setResult(`source-test-${sourceId}`, 'info', `????????? ${modelId}...`);

  try {
    const runSingleTest = (capability) => requestJson('/api/settings/test-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, modelId: model.id, capability })
    });

    let testResult;
    if (capabilities.includes('text') && capabilities.includes('image')) {
      const textResult = await runSingleTest('text');
      const imageResult = await runSingleTest('image');
      testResult = {
        testedAt: imageResult.testedAt || textResult.testedAt,
        message: `${textResult.message} / ${imageResult.message}`,
        capability: 'text,image'
      };
    } else {
      const capability = capabilities[0] || 'text';
      const data = await runSingleTest(capability);
      testResult = {
        testedAt: data.testedAt,
        message: data.message,
        capability: data.capability || capability
      };
    }

    model.lastTest = { success: true, ...testResult };
    renderModelSources();
    setResult(`source-test-${sourceId}`, 'success', `${model.label || model.id} ${testResult.capability} ??????`);
  } catch (err) {
    model.lastTest = {
      success: false,
      testedAt: new Date().toISOString(),
      message: err.message,
      capability: capabilities.join(',') || 'text'
    };
    renderModelSources();
    setResult(`source-test-${sourceId}`, 'error', `${model.label || model.id} ????????{err.message}`);
  }
}

function updateTaskBinding(taskKey, value) {
  if (!value) {
    state.taskBindings[taskKey] = null;
    renderTaskBindings();
    return;
  }

  const [sourceId, modelId] = value.split('::');
  const source = getSourceById(sourceId);
  const model = source ? getModelById(source, modelId) : null;
  state.taskBindings[taskKey] = {
    sourceId,
    modelId,
    reasoningMode: supportsReasoning(model) ? (state.taskBindings[taskKey]?.reasoningMode || 'normal') : 'normal'
  };
  renderTaskBindings();
}

function updateTaskReasoningMode(taskKey, reasoningMode) {
  if (!taskReasoningAvailable(taskKey)) {
    if (state.taskBindings[taskKey]) {
      state.taskBindings[taskKey].reasoningMode = 'normal';
    }
    renderTaskBindings();
    return;
  }
  if (!state.taskBindings[taskKey]) {
    state.taskBindings[taskKey] = {
      sourceId: '',
      modelId: '',
      reasoningMode
    };
    renderTaskBindings();
    return;
  }
  state.taskBindings[taskKey].reasoningMode = reasoningMode;
  renderTaskBindings();
}

async function loadSettings() {
  try {
    const data = await requestJson('/api/settings');

    fillScalarSettings(data.settings || {});
    state.modelSources = (data.modelSources || []).map((source) => ensureSourceShape(source));
    state.taskBindings = data.taskBindings || {};
    normalizeReasoningBindings();
    renderFilePickerMode();
    renderModelSources();
    renderTaskBindings();
    initToolPathDropzones();
  } catch (err) {
    console.error('加载设置失败:', err);
  }
}

async function logoutSettingsAuth() {
  try {
    await requestJson('/api/settings/auth/logout', { method: 'POST' });
  } finally {
    window.location.href = '/settings-login.html';
  }
}

async function clearSettingsPassword() {
  if (!confirm('Disable the password requirement for the settings page?')) return;
  const input = document.getElementById('SETTINGS_ACCESS_PASSWORD');
  if (input) input.value = '__CLEAR__';
  await saveSettings();
}

async function saveSettings() {
  const saveMsg = document.getElementById('save-msg');
  saveMsg.className = 'save-msg';
  saveMsg.textContent = '保存中...';
  saveMsg.style.display = 'inline';

  const payload = collectCurrentSettingsPayload();

  try {
    await requestJson('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    saveMsg.className = 'save-msg success';
    saveMsg.textContent = '设置已保存';
    await loadSettings();
    setTimeout(() => {
      saveMsg.className = 'save-msg';
      saveMsg.style.display = 'none';
    }, 3000);
  } catch (err) {
    saveMsg.className = 'save-msg error';
    saveMsg.textContent = `保存失败：${err.message}`;
  }
}

function collectCurrentSettingsPayload() {
  const payload = {};
  for (const key of SCALAR_SETTING_KEYS) {
    const element = document.getElementById(key);
    if (!element) continue;
    payload[key] = element.value;
  }

  payload.MODEL_SOURCES_JSON = state.modelSources;
  payload.TASK_MODEL_BINDINGS_JSON = state.taskBindings;
  return payload;
}

async function exportSettings() {
  try {
    const data = await requestJson('/api/settings/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `liveflow-settings-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    alert(`导出失败：${err.message}`);
  }
}

async function importSettingsFromFile(file) {
  if (!file) return;

  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    await requestJson('/api/settings/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    await loadSettings();
    alert('配置导入成功');
  } catch (err) {
    alert(`导入失败：${err.message}`);
  }
}

function initImportInput() {
  const input = document.getElementById('settings-import-input');
  if (!input) return;
  input.addEventListener('change', () => {
    if (input.files?.length) {
      importSettingsFromFile(input.files[0]);
      input.value = '';
    }
  });
}

async function testTool(tool) {
  const meta = TOOL_TEST_MAP[tool];
  if (!meta) return;
  const input = document.getElementById(meta.inputId);

  setResult(meta.resultId, 'info', '测试中...');

  try {
    const data = await requestJson(meta.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: input.value })
    });
    setResult(meta.resultId, 'success', `可用：${data.version}`);
  } catch (err) {
    setResult(meta.resultId, 'error', err.message);
  }
}

function getTencentPayload() {
  return {
    secretId: document.getElementById('TENCENT_SECRET_ID').value,
    secretKey: document.getElementById('TENCENT_SECRET_KEY').value,
    region: document.getElementById('TENCENT_REGION').value
  };
}

async function testTencentConfig() {
  setResult('test-tencent-result', 'info', '测试中...');
  try {
    const data = await requestJson('/api/settings/test-tencent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(getTencentPayload())
    });
    setResult('test-tencent-result', 'success', data.message || '腾讯云连接成功');
  } catch (err) {
    setResult('test-tencent-result', 'error', err.message);
  }
}

async function testCosConfig() {
  setResult('test-cos-result', 'info', '测试中...');
  try {
    const data = await requestJson('/api/settings/test-cos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...getTencentPayload(),
        bucket: document.getElementById('COS_BUCKET').value,
        region: document.getElementById('COS_REGION').value
      })
    });
    setResult('test-cos-result', 'success', data.message || 'COS 连接成功');
  } catch (err) {
    setResult('test-cos-result', 'error', err.message);
  }
}

async function testAsrConfig() {
  setResult('test-asr-result', 'info', '测试中...');
  try {
    const data = await requestJson('/api/settings/test-asr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...getTencentPayload(),
        engineModelType: document.getElementById('ASR_ENGINE_MODEL_TYPE').value
      })
    });
    setResult('test-asr-result', 'success', data.message || 'ASR 连接成功');
  } catch (err) {
    setResult('test-asr-result', 'error', err.message);
  }
}

const FilePickerProvider = {
  async pickExecutable(targetInputId) {
    if (typeof window.liveflowDesktop?.pickExecutable === 'function') {
      try {
        const result = await Promise.resolve(window.liveflowDesktop.pickExecutable());
        if (result) {
          const input = document.getElementById(targetInputId);
          if (input) input.value = result;
          return;
        }
      } catch (err) {
        console.warn('系统文件对话框不可用，回退到 Web 选择器:', err);
      }
    }

    openBrowser(targetInputId);
  }
};

function pickExecutable(targetInputId) {
  FilePickerProvider.pickExecutable(targetInputId);
}

function openBrowser(targetInputId) {
  browserTargetId = targetInputId;
  document.getElementById('file-browser-modal').style.display = 'flex';
  const input = document.getElementById(targetInputId);
  browseTo(input?.value?.trim() || '');
}

async function browseTo(dirPath) {
  const listEl = document.getElementById('browser-list');
  const pathEl = document.getElementById('browser-current-path');
  const upBtn = document.getElementById('browser-up-btn');

  listEl.innerHTML = '<div style="padding:20px;text-align:center;color:#9ca3af;">加载中...</div>';

  try {
    const url = dirPath ? `/api/browse?path=${encodeURIComponent(dirPath)}` : '/api/browse';
    const data = await requestJson(url);

    browserParent = data.parent;
    pathEl.textContent = data.path || '（磁盘列表）';
    upBtn.disabled = !data.path;
    document.getElementById('browser-manual-path').value = data.path || '';

    if (!data.entries?.length) {
      listEl.innerHTML = '<div style="padding:20px;text-align:center;color:#9ca3af;">目录为空</div>';
      return;
    }

    listEl.innerHTML = '';
    for (const entry of data.entries) {
      const item = document.createElement('div');
      item.className = 'browser-item';
      item.innerHTML = `<span>${entry.isDir ? '📁' : '📄'}</span><span class="browser-item-name">${escapeHtml(entry.name)}</span>`;
      item.onclick = () => {
        if (entry.isDir) {
          browseTo(entry.fullPath);
        } else {
          selectBrowserFile(entry.fullPath);
        }
      };
      listEl.appendChild(item);
    }
  } catch (err) {
    listEl.innerHTML = `<div style="padding:16px 18px;color:#991b1b;">${escapeHtml(err.message)}</div>`;
  }
}

function selectBrowserFile(filePath) {
  const input = document.getElementById(browserTargetId);
  if (input) input.value = filePath;
  closeBrowser();
}

function browserGoUp() {
  browseTo(browserParent || '');
}

function browserGoManual() {
  browseTo(document.getElementById('browser-manual-path').value.trim());
}

function closeBrowser() {
  document.getElementById('file-browser-modal').style.display = 'none';
  browserTargetId = null;
  browserParent = null;
}

function handleModalOverlayClick(event) {
  if (event.target === document.getElementById('file-browser-modal')) {
    closeBrowser();
  }
}

function decodeFileUri(uri) {
  const decoded = decodeURIComponent(uri.replace(/^file:\/\//i, ''));
  if (/^\/[A-Za-z]:\//.test(decoded)) {
    return decoded.slice(1).replace(/\//g, '\\');
  }
  return decoded.replace(/\//g, '\\');
}

function extractDroppedPath(event) {
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    const file = files[0];
    if (file.path) return file.path;
  }

  const uriList = event.dataTransfer?.getData('text/uri-list');
  if (uriList) {
    const first = uriList.split('\n').map((item) => item.trim()).find(Boolean);
    if (first?.startsWith('file://')) return decodeFileUri(first);
  }

  const text = event.dataTransfer?.getData('text/plain')?.trim();
  if (text?.startsWith('file://')) return decodeFileUri(text);
  if (text && /^[A-Za-z]:\\/.test(text)) return text;
  return '';
}

function initToolPathDropzones() {
  for (const inputId of TOOL_PATH_INPUT_IDS) {
    const input = document.getElementById(inputId);
    if (!input || input.dataset.dropReady === '1') continue;

    input.dataset.dropReady = '1';
    input.addEventListener('dragover', (event) => {
      event.preventDefault();
      input.style.borderColor = '#2563eb';
      input.style.boxShadow = '0 0 0 3px rgba(37,99,235,0.1)';
    });
    input.addEventListener('dragleave', () => {
      input.style.borderColor = '';
      input.style.boxShadow = '';
    });
    input.addEventListener('drop', (event) => {
      event.preventDefault();
      input.style.borderColor = '';
      input.style.boxShadow = '';
      const droppedPath = extractDroppedPath(event);
      if (droppedPath) {
        input.value = droppedPath;
      }
    });
  }
}

initImportInput();
loadSettings();
