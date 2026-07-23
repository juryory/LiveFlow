/**
 * LiveFlow frontend app logic.
 */

const API_BASE = '/api';

let tasks = [];
let refreshInterval = null;
let currentTaskDetailId = null;

const urlInput = document.getElementById('url-input');
const urlBtn = document.getElementById('url-btn');
const tasksList = document.getElementById('tasks-list');
const taskModal = document.getElementById('task-modal');
const filesModal = document.getElementById('files-modal');
const contentModal = document.getElementById('content-modal');
const stepModal = document.getElementById('step-modal');

// SSE connections per task
const taskSseConnections = new Map();
// In-memory log store: taskId -> array of log entry objects
const taskLogs = new Map();
// In-memory live task state from SSE
const taskLiveState = new Map();
// Active uploads: placeholderId -> { name, size, progress }
const activeUploads = new Map();
const MAX_TASK_LOGS = 200;

// Step modal context: { taskId } for an existing task, or { placeholderId } for a live drop still uploading
let stepModalContext = null;
// Live uploads awaiting step selection: placeholderId -> { taskId, skipSteps, started, cancelled }
const liveUploadState = new Map();

// 生图文章 优先展示在最前，并默认勾选
const OPTIONAL_STEPS = [
  { key: 'image_article', name: '生成生图文章 ⭐' },
  { key: 'article', name: '生成公众号文章1' },
  { key: 'article2', name: '生成公众号文章2' },
  { key: 'cover', name: '生成配图 (需要公众号文章2)', requires: 'article2' },
  { key: 'image_cover', name: '生图文章配图 (9:21红白·需生图文章)', requires: 'image_article' },
  { key: 'timeline', name: '生成时间轴', skipKeys: ['timeline_parts', 'timeline_merge'] },
  { key: 'clips', name: '短视频打点', skipKeys: ['clips_parts', 'clips_merge'] },
  { key: 'short_subtitle', name: '短视频逐字稿 (≤16字/行)' },
  { key: 'denoise_audio', name: '音频降噪 (给人听，较慢，与后续步骤并行)' },
  // 默认不勾选：需先在设置页给「HTML长图」绑定文本模型，否则勾选会导致工作流校验失败
  { key: 'html_article', name: 'HTML长图 (公众号长图网页·需公众号文章2·需绑定HTML长图模型)', requires: 'article2', defaultOff: true }
];

// 记忆上一次的步骤选择；首次默认勾选除 defaultOff 外的所有可选步骤
const STEP_STORAGE_KEY = 'liveflow_selected_steps';
const DEFAULT_CHECKED_STEPS = OPTIONAL_STEPS.filter((step) => !step.defaultOff).map((step) => step.key);

function getRememberedSteps() {
  try {
    const raw = localStorage.getItem(STEP_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch (_) { /* ignore */ }
  return new Set(DEFAULT_CHECKED_STEPS);
}

function saveRememberedSteps(keys) {
  try {
    localStorage.setItem(STEP_STORAGE_KEY, JSON.stringify([...keys]));
  } catch (_) { /* ignore */ }
}

// 短视频工作流：只跑 转码 → 上传COS → ASR → 短视频逐字稿，其它全部跳过（含音频降噪）
const SHORT_VIDEO_SKIP_STEPS = [
  'split_srt', 'merge_srt', 'summary_parts', 'full_transcript', 'summary_merge',
  'clips_parts', 'timeline_parts', 'clips_merge', 'timeline_merge',
  'article', 'article2', 'image_article', 'denoise_audio', 'cover', 'image_cover', 'html_article'
];

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initDropzone();
  initUrlUpload();
  initModals();
  loadTasks();
  startAutoRefresh();
});

function initTabs() {
  const tabButtons = document.querySelectorAll('.tab-btn');
  const tabContents = document.querySelectorAll('.tab-content');

  tabButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const tab = button.dataset.tab;
      tabButtons.forEach((item) => item.classList.remove('active'));
      tabContents.forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
      document.getElementById(`${tab}-tab`).classList.add('active');
    });
  });
}

function initDropzone() {
  setupDropzone(
    document.getElementById('dropzone-live'),
    document.getElementById('file-input-live'),
    'live'
  );
  setupDropzone(
    document.getElementById('dropzone-short'),
    document.getElementById('file-input-short'),
    'short'
  );
}

function setupDropzone(zone, input, type) {
  if (!zone || !input) return;
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('dragover', (event) => {
    event.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => {
    zone.classList.remove('dragover');
  });
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    zone.classList.remove('dragover');
    if (event.dataTransfer.files.length > 0) {
      handleUpload(event.dataTransfer.files[0], type);
    }
  });
  input.addEventListener('change', () => {
    if (input.files.length > 0) {
      handleUpload(input.files[0], type);
    }
    input.value = '';
  });
}

function handleUpload(file, type) {
  if (type === 'short') {
    // 短视频：直接上传，上传完成后自动执行短视频工作流
    uploadFile(file, 'short');
    return;
  }

  // 直播：拖入即可选择步骤，无需等待上传完成；上传完成后自动按所选步骤启动
  const placeholderId = `uploading_${Date.now()}`;
  liveUploadState.set(placeholderId, { taskId: null, skipSteps: null, started: false, cancelled: false });
  showStepModal({ placeholderId });
  uploadFile(file, 'live', placeholderId);
}

function initUrlUpload() {
  urlBtn.addEventListener('click', downloadFromUrl);
  urlInput.addEventListener('keypress', (event) => {
    if (event.key === 'Enter') {
      downloadFromUrl();
    }
  });
}

function initModals() {
  document.getElementById('close-modal').addEventListener('click', () => {
    currentTaskDetailId = null;
    taskModal.classList.remove('active');
  });
  document.getElementById('close-files-modal').addEventListener('click', () => {
    filesModal.classList.remove('active');
  });
  document.getElementById('close-content-modal').addEventListener('click', () => {
    contentModal.classList.remove('active');
  });
  document.getElementById('close-step-modal').addEventListener('click', closeStepModal);
  document.getElementById('step-modal-cancel').addEventListener('click', closeStepModal);
  document.getElementById('step-modal-confirm').addEventListener('click', confirmStepModal);

  [taskModal, filesModal, contentModal, stepModal].forEach((modal) => {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) {
        if (modal === taskModal) {
          currentTaskDetailId = null;
        }
        if (modal === stepModal) {
          closeStepModal();
          return;
        }
        modal.classList.remove('active');
      }
    });
  });
}

// 关闭步骤/工作流类型选择弹窗；若为直播拖入流程则标记取消，避免上传完成后自动启动
function closeStepModal() {
  if (stepModalContext?.placeholderId) {
    const entry = liveUploadState.get(stepModalContext.placeholderId);
    if (entry && !entry.started) {
      entry.cancelled = true;
    }
  }
  stepModalContext = null;
  stepModal.classList.remove('active');
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json()
    : { error: await response.text() };

  if (!response.ok || payload.success === false) {
    throw new Error(payload.error || '\u8bf7\u6c42\u5931\u8d25');
  }

  return payload;
}

function uploadWithProgress(formData, placeholderId) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/upload`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const progress = Math.round((event.loaded / event.total) * 100);
        const upload = activeUploads.get(placeholderId);
        if (upload) {
          upload.progress = progress;
          const fill = document.querySelector(`[data-upload-id="${placeholderId}"] .progress-fill`);
          if (fill) fill.style.width = `${progress}%`;
          const label = document.querySelector(`[data-upload-id="${placeholderId}"] .upload-progress-label`);
          if (label) label.textContent = `${progress}%`;
        }
      }
    };

    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch (e) { return reject(new Error('\u54cd\u5e94\u89e3\u6790\u5931\u8d25')); }
      if (xhr.status >= 200 && xhr.status < 300 && data.success !== false) {
        resolve(data);
      } else {
        reject(new Error(data.error || `HTTP ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error('\u7f51\u7edc\u9519\u8bef'));
    xhr.send(formData);
  });
}

async function uploadFile(file, workflowType, placeholderId) {
  const formData = new FormData();
  formData.append('video', file);

  // 立即在任务列表显示上传占位
  if (!placeholderId) placeholderId = `uploading_${Date.now()}`;
  activeUploads.set(placeholderId, { name: file.name, size: file.size, progress: 0 });
  renderTasks();
  document.querySelector('.tasks-section')?.scrollIntoView({ behavior: 'smooth' });

  try {
    const data = await uploadWithProgress(formData, placeholderId);
    activeUploads.delete(placeholderId);
    await loadTasks();

    if (workflowType === 'short') {
      startShortVideoWorkflow(data.taskId);
      return;
    }

    // \u76f4\u64ad\uff1a\u4e0a\u4f20\u5b8c\u6210\uff0c\u8bb0\u5f55 taskId\uff0c\u82e5\u6b65\u9aa4\u5df2\u9009\u597d\u5219\u7acb\u5373\u542f\u52a8
    const entry = liveUploadState.get(placeholderId);
    if (entry && !entry.cancelled) {
      entry.taskId = data.taskId;
      maybeStartLive(placeholderId);
    } else {
      showNotification('\u4e0a\u4f20\u5b8c\u6210\uff0c\u53ef\u5728\u4efb\u52a1\u5361\u7247\u4e0a\u914d\u7f6e\u5e76\u542f\u52a8', 'info');
    }
  } catch (err) {
    activeUploads.delete(placeholderId);
    liveUploadState.delete(placeholderId);
    renderTasks();
    showNotification(`\u4e0a\u4f20\u5931\u8d25: ${err.message}`, 'error');
  }
}

// \u76f4\u64ad\u4e0a\u4f20\uff1ataskId \u4e0e skipSteps \u90fd\u5c31\u7eea\u540e\u81ea\u52a8\u542f\u52a8
async function maybeStartLive(placeholderId) {
  const entry = liveUploadState.get(placeholderId);
  if (!entry || entry.started || entry.cancelled) return;
  if (!entry.taskId || !entry.skipSteps) return;

  entry.started = true;
  liveUploadState.delete(placeholderId);

  try {
    await requestJson(`${API_BASE}/tasks/${entry.taskId}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skipSteps: entry.skipSteps })
    });
    showNotification('\u76f4\u64ad\u5de5\u4f5c\u6d41\u5df2\u542f\u52a8', 'success');
    await loadTasks();
  } catch (err) {
    showNotification(`\u542f\u52a8\u5931\u8d25: ${err.message}`, 'error');
  }
}

async function downloadFromUrl() {
  const url = urlInput.value.trim();
  if (!url) {
    showNotification('Please enter a URL', 'error');
    return;
  }

  urlInput.value = '';
  urlBtn.disabled = true;

  try {
    const data = await requestJson(`${API_BASE}/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    urlBtn.disabled = false;
    showNotification('Download started', 'success');
    await loadTasks();
    connectTaskSse(data.taskId);
    document.querySelector('.tasks-section')?.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    urlBtn.disabled = false;
    showNotification(`Download failed: ${err.message}`, 'error');
  }
}

function showWorkflowTypeModal(taskId) {
  stepModalContext = { taskId };
  const body = document.getElementById('step-modal-body');
  const footer = document.getElementById('step-modal-footer');
  document.querySelector('#step-modal .modal-header h3').textContent = '选择工作流类型';
  footer.style.display = 'none';

  body.innerHTML = `
    <p class="step-modal-hint">请选择要执行的工作流：</p>
    <div class="workflow-type-options">
      <button class="workflow-type-card" type="button" data-type="live">
        <div class="workflow-type-title">🎬 直播工作流</div>
        <div class="workflow-type-desc">转码 → ASR → 分段总结 → 公众号文章 / 时间轴 / 短视频打点 / 配图 等完整产物</div>
      </button>
      <button class="workflow-type-card" type="button" data-type="short">
        <div class="workflow-type-title">📝 短视频工作流</div>
        <div class="workflow-type-desc">只做：音频处理 → ASR → 逐字稿（≤16字/行），适合剪辑素材</div>
      </button>
    </div>
  `;

  body.querySelectorAll('.workflow-type-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.type;
      if (type === 'live') {
        showStepModal({ taskId });
      } else {
        startShortVideoWorkflow(taskId);
      }
    });
  });

  stepModal.classList.add('active');
}

async function startShortVideoWorkflow(taskId) {
  stepModal.classList.remove('active');
  document.getElementById('step-modal-footer').style.display = '';
  stepModalContext = null;

  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skipSteps: SHORT_VIDEO_SKIP_STEPS })
    });
    showNotification('短视频工作流已启动', 'success');
    await loadTasks();
  } catch (err) {
    showNotification(`启动失败: ${err.message}`, 'error');
  }
}

// context: { taskId } 现有任务；或 { placeholderId } 直播拖入、上传进行中
function showStepModal(context) {
  stepModalContext = context;
  const remembered = getRememberedSteps();
  const body = document.getElementById('step-modal-body');
  document.querySelector('#step-modal .modal-header h3').textContent = '选择执行步骤';
  document.getElementById('step-modal-footer').style.display = '';
  body.innerHTML = `
    <p class="step-modal-hint">\u4ee5\u4e0b\u57fa\u7840\u6b65\u9aa4\u5c06\u81ea\u52a8\u6267\u884c\uff08\u4e0d\u53ef\u8df3\u8fc7\uff09\uff1a</p>
    <div class="step-required-list">
      \u8f6c\u7801 \u2192 \u4e0a\u4f20COS \u2192 ASR\u8bc6\u522b \u2192 \u62c6\u5206\u5b57\u5e55 \u2192 \u5408\u5e76\u5b57\u5e55 \u2192 \u5206\u6bb5\u603b\u7ed3 \u2192 \u5408\u5e76\u603b\u7ed3
    </div>
    <p class="step-modal-hint" style="margin-top:16px">\u8bf7\u9009\u62e9\u8981\u751f\u6210\u7684AI\u8f93\u51fa\u5185\u5bb9\uff1a</p>
    <div class="step-options">
      ${OPTIONAL_STEPS.map((step) => `
        <label class="step-option">
          <input type="checkbox" class="step-checkbox" data-key="${step.key}" ${remembered.has(step.key) ? 'checked' : ''} onchange="syncStepDependencies()">
          <span>${step.name}</span>
        </label>
      `).join('')}
    </div>
  `;

  syncStepDependencies();
  stepModal.classList.add('active');
}

// 前置步骤未勾选时，禁用并取消勾选依赖它的步骤（如 生成配图←公众号文章2、生图文章配图←生图文章）
function syncStepDependencies() {
  const boxes = document.querySelectorAll('#step-modal-body .step-checkbox');
  const byKey = {};
  boxes.forEach((cb) => { byKey[cb.dataset.key] = cb; });

  // OPTIONAL_STEPS 中前置步骤排在依赖步骤之前，单次正向遍历即可
  OPTIONAL_STEPS.forEach((step) => {
    if (!step.requires) return;
    const cb = byKey[step.key];
    if (!cb) return;
    const req = byKey[step.requires];
    const satisfied = Boolean(req && req.checked && !req.disabled);
    cb.disabled = !satisfied;
    if (!satisfied) cb.checked = false;
    const label = cb.closest('.step-option');
    if (label) label.classList.toggle('disabled', !satisfied);
  });
}

async function confirmStepModal() {
  const context = stepModalContext;
  if (!context) return;

  const checkboxes = document.querySelectorAll('#step-modal-body .step-checkbox');
  const checkedKeys = new Set([...checkboxes].filter((cb) => cb.checked).map((cb) => cb.dataset.key));
  saveRememberedSteps(checkedKeys);
  const skipSteps = OPTIONAL_STEPS.flatMap((s) => (checkedKeys.has(s.key) ? [] : (s.skipKeys || [s.key])));

  stepModalContext = null;
  stepModal.classList.remove('active');

  // 直播拖入流程：上传可能仍在进行，记录所选步骤，待上传完成后自动启动
  if (context.placeholderId) {
    const entry = liveUploadState.get(context.placeholderId);
    if (entry && !entry.cancelled) {
      entry.skipSteps = skipSteps;
      if (entry.taskId) {
        maybeStartLive(context.placeholderId);
      } else {
        showNotification('已记录执行步骤，上传完成后将自动启动', 'info');
      }
    }
    return;
  }

  // 现有任务：立即启动
  const taskId = context.taskId;
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skipSteps })
    });
    showNotification('\u5de5\u4f5c\u6d41\u5df2\u542f\u52a8', 'success');
    await loadTasks();
  } catch (err) {
    showNotification(`\u542f\u52a8\u5931\u8d25: ${err.message}`, 'error');
  }
}

async function startWorkflow(taskId) {
  showStepModal({ taskId });
}

async function executeTask(taskId, payload, successMessage) {
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    showNotification(successMessage || '\u6267\u884c\u8bf7\u6c42\u5df2\u63d0\u4ea4', 'success');
    await loadTasks();
    currentTaskDetailId = taskId;
    await showTaskDetail(taskId);
  } catch (err) {
    showNotification(err.message, 'error');
  }
}

async function retryTask(taskId) {
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/retry`, { method: 'POST' });
    showNotification('\u4efb\u52a1\u5df2\u91cd\u65b0\u542f\u52a8', 'success');
    await loadTasks();
    if (currentTaskDetailId === taskId) {
      await showTaskDetail(taskId);
    }
  } catch (err) {
    showNotification(`\u91cd\u8bd5\u5931\u8d25: ${err.message}`, 'error');
  }
}

async function branchTask(taskId, startFromStep = '') {
  try {
    const payload = startFromStep ? { startFromStep } : {};
    const data = await requestJson(`${API_BASE}/tasks/${taskId}/branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    showNotification(`分支任务已启动${data.startFromStep ? `：从 ${data.startFromStep} 开始` : ''}`, 'success');
    await loadTasks();
    currentTaskDetailId = data.taskId;
    await showTaskDetail(data.taskId);
  } catch (err) {
    showNotification(`创建分支任务失败: ${err.message}`, 'error');
  }
}

async function cancelTask(taskId) {
  if (!confirm('\u786e\u5b9a\u8981\u53d6\u6d88\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f')) return;

  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/cancel`, { method: 'POST' });
    showNotification('\u4efb\u52a1\u5df2\u53d6\u6d88', 'success');
    await loadTasks();
    if (currentTaskDetailId === taskId) {
      await showTaskDetail(taskId);
    }
  } catch (err) {
    showNotification(`\u53d6\u6d88\u5931\u8d25: ${err.message}`, 'error');
  }
}

async function deleteTask(taskId) {
  if (!confirm('\u786e\u5b9a\u8981\u5220\u9664\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f')) return;

  try {
    await requestJson(`${API_BASE}/tasks/${taskId}`, { method: 'DELETE' });
    showNotification('\u4efb\u52a1\u5df2\u5220\u9664', 'success');
    disconnectTaskSse(taskId);
    taskLogs.delete(taskId);
    if (currentTaskDetailId === taskId) {
      currentTaskDetailId = null;
      taskModal.classList.remove('active');
    }
    await loadTasks();
  } catch (err) {
    showNotification(`\u5220\u9664\u5931\u8d25: ${err.message}`, 'error');
  }
}

async function loadTasks() {
  try {
    const data = await requestJson(`${API_BASE}/tasks`);
    tasks = data.tasks || [];
    renderTasks();
  } catch (err) {
    console.error('\u52a0\u8f7d\u4efb\u52a1\u5931\u8d25:', err);
  }
}

function getTaskLiveState(taskId) {
  if (!taskLiveState.has(taskId)) taskLiveState.set(taskId, {});
  return taskLiveState.get(taskId);
}

function updateTaskFromEvent(taskId, patch = {}) {
  const task = tasks.find((item) => item.id === taskId);
  if (!task) return;
  Object.assign(task, patch);
}

function getTaskProgressValue(task) {
  const live = taskLiveState.get(task.id) || {};
  if (task.status === 'processing' && typeof live.stepProgress === 'number') {
    return Math.max(0, Math.min(100, live.stepProgress));
  }
  return Number(task.progress) || 0;
}

function getTaskProgressLabel(task) {
  const live = taskLiveState.get(task.id) || {};
  if (task.status === 'processing' && live.progressDetail) {
    return live.progressDetail;
  }
  return `${Number(task.progress) || 0}%`;
}
function renderTasks() {
  const uploadHtml = [...activeUploads.entries()].map(([id, upload]) => {
    if (upload.isDownload) {
      return `
    <div class="task-card" data-upload-id="${id}">
      <div class="task-header">
        <span class="task-name">${escapeHtml(upload.name)}</span>
        <span class="task-status processing">\u4e0b\u8f7d\u4e2d</span>
      </div>
      <div class="task-info">
        <span>\u6b63\u5728\u4e0b\u8f7d\uff0c\u8bf7\u7a0d\u5019...</span>
      </div>
      <div class="task-progress">
        <div class="progress-bar">
          <div class="progress-fill" style="width: 100%; animation: indeterminate 1.5s infinite linear; background: repeating-linear-gradient(90deg,#3b82f6 0,#93c5fd 50%,#3b82f6 100%); background-size: 200%"></div>
        </div>
      </div>
    </div>`;
    }
    return `
    <div class="task-card" data-upload-id="${id}">
      <div class="task-header">
        <span class="task-name">${escapeHtml(upload.name)}</span>
        <span class="task-status processing">\u4e0a\u4f20\u4e2d</span>
      </div>
      <div class="task-info">
        <span>\u6587\u4ef6\u5927\u5c0f: ${formatSize(upload.size)}</span>
        <span class="upload-progress-label">${upload.progress}%</span>
      </div>
      <div class="task-progress">
        <div class="progress-bar">
          <div class="progress-fill" style="width: ${upload.progress}%"></div>
        </div>
      </div>
    </div>`;
  }).join('');

  if (tasks.length === 0 && activeUploads.size === 0) {
    tasksList.innerHTML = '<p class="empty-message">\u6682\u65e0\u4efb\u52a1</p>';
    // Disconnect all SSE connections
    taskSseConnections.forEach((_, id) => disconnectTaskSse(id));
    return;
  }

  tasksList.innerHTML = uploadHtml + tasks.map((task) => {
    const taskFolder = getTaskFolder(task);
    const isRunning = task.status === 'processing';
    return `
      <div class="task-card" data-id="${task.id}">
        <div class="task-header">
          <span class="task-name">${escapeHtml(task.video_name)}</span>
          <span class="task-status ${escapeHtml(task.status)}">${getStatusText(task.status)}</span>
        </div>
        <div class="task-info">
          <span>\u521b\u5efa\u65f6\u95f4: ${formatTime(task.created_at)}</span>
          ${task.current_step ? `<span>\u5f53\u524d\u6b65\u9aa4: ${escapeHtml(task.current_step)}</span>` : ''}
          ${taskFolder ? `<span>\u76ee\u5f55: ${escapeHtml(taskFolder)}</span>` : ''}
        </div>
        <div class="task-progress">
          <div class="progress-bar">
            <div class="progress-fill" style="width: ${getTaskProgressValue(task)}%"></div>
          </div>
        </div>
        <div class="task-progress-text">${escapeHtml(getTaskProgressLabel(task))}</div>
        <div class="task-actions">
          <button class="btn secondary" onclick="showTaskDetail('${task.id}')">\u8be6\u60c5</button>
          ${taskFolder ? `<button class="btn secondary" onclick="showFiles('${task.id}')">\u6587\u4ef6</button>` : ''}
          ${task.status === 'pending' ? `<button class="btn success" onclick="showWorkflowTypeModal('${task.id}')">\u914d\u7f6e\u5e76\u542f\u52a8</button>` : ''}
          ${task.status === 'partial' ? `<button class="btn success" onclick="startWorkflow('${task.id}')">\u7ee7\u7eed</button>` : ''}
          ${task.status === 'failed' ? `<button class="btn primary" onclick="retryTask('${task.id}')">\u91cd\u8bd5</button>` : ''}
          ${!isRunning && ['partial', 'failed', 'completed'].includes(task.status) ? `<button class="btn secondary" onclick="branchTask('${task.id}')">\u5206\u652f\u4efb\u52a1</button>` : ''}
          ${isRunning ? `<button class="btn danger" onclick="cancelTask('${task.id}')">\u53d6\u6d88</button>` : ''}
          <button class="btn danger" onclick="deleteTask('${task.id}')">\u5220\u9664</button>
        </div>
        <div class="task-logs-wrapper${isRunning ? ' expanded' : ''}" id="task-logs-wrapper-${task.id}">
          <div class="task-logs" id="task-logs-${task.id}"></div>
        </div>
      </div>
    `;
  }).join('');

  // Restore logs for each task and manage SSE connections
  tasks.forEach((task) => {
    renderTaskLogs(task.id);
    if (task.status === 'processing') {
      connectTaskSse(task.id);
    } else {
      disconnectTaskSse(task.id);
      const live = taskLiveState.get(task.id);
      if (live) {
        delete live.stepProgress;
        delete live.progressDetail;
      }
    }
  });
}

// ─── SSE Management ───────────────────────────────────────────────────────────

function connectTaskSse(taskId) {
  if (taskSseConnections.has(taskId)) return;

  const evtSource = new EventSource(`${API_BASE}/tasks/${taskId}/logs`);
  taskSseConnections.set(taskId, evtSource);

  evtSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      appendTaskLog(taskId, data);
    } catch (err) {
      // ignore parse errors
    }
  };

  evtSource.onerror = () => {
    disconnectTaskSse(taskId);
  };
}

function disconnectTaskSse(taskId) {
  const conn = taskSseConnections.get(taskId);
  if (conn) {
    conn.close();
    taskSseConnections.delete(taskId);
  }
}

// ─── Log Management ───────────────────────────────────────────────────────────

function getOrCreateLogs(taskId) {
  if (!taskLogs.has(taskId)) taskLogs.set(taskId, []);
  return taskLogs.get(taskId);
}

function trimTaskLogs(logs) {
  if (logs.length > MAX_TASK_LOGS) {
    logs.splice(0, logs.length - MAX_TASK_LOGS);
  }
}

function updateTaskCard(taskId) {
  const task = tasks.find((item) => item.id === taskId);
  if (!task) return;

  const card = document.querySelector(`.task-card[data-id="${taskId}"]`);
  if (!card) {
    renderTasks();
    return;
  }

  const progressFill = card.querySelector('.progress-fill');
  if (progressFill) {
    progressFill.style.width = `${getTaskProgressValue(task)}%`;
  }

  const progressText = card.querySelector('.task-progress-text');
  if (progressText) {
    progressText.textContent = getTaskProgressLabel(task);
  }

  const status = card.querySelector('.task-status');
  if (status) {
    status.className = `task-status ${task.status}`;
    status.textContent = getStatusText(task.status);
  }

  const infoSpans = card.querySelectorAll('.task-info span');
  if (infoSpans.length > 1 && task.current_step) {
    const currentStepNode = Array.from(infoSpans).find((node) => node.textContent.includes('当前步骤'));
    if (currentStepNode) {
      currentStepNode.textContent = `当前步骤: ${task.current_step}`;
    }
  }
}

function appendTaskLog(taskId, event) {
  const logs = getOrCreateLogs(taskId);

  if (event.type === 'progress') {
    const live = getTaskLiveState(taskId);
    live.stepProgress = Number(event.progress) || 0;
    live.progressDetail = event.detail || `${event.stepName || 'Processing'} ${Math.round(Number(event.progress) || 0)}%`;

    updateTaskFromEvent(taskId, {
      status: 'processing',
      current_step: event.stepName || 'Processing'
    });

    updateTaskCard(taskId);
    return;
  }

  if (event.type === 'download_complete') {
    const live = getTaskLiveState(taskId);
    live.stepProgress = 100;
    live.progressDetail = 'Download complete';
    showNotification('下载完成，请选择要执行的步骤', 'success');
    loadTasks().then(() => setTimeout(() => showStepModal({ taskId }), 300));
    return;
  }

  if (event.type === 'download_failed') {
    showNotification(`Download failed: ${event.error || 'Unknown error'}`, 'error');
    loadTasks();
    return;
  }

  if (event.type === 'stream_chunk') {
    const last = logs[logs.length - 1];
    if (last && last.type === 'stream_content') {
      last.content += event.chunk;
    } else {
      logs.push({ type: 'stream_content', content: event.chunk || '' });
    }
  } else if (event.type === 'stream_start') {
    logs.push({ type: 'stream_start', label: event.label || '' });
    logs.push({ type: 'stream_content', content: '' });
  } else if (event.type === 'stream_end') {
    logs.push({ type: 'stream_end' });
  } else if (event.type === 'log') {
    logs.push({ type: 'log', level: event.level, message: event.message });
  } else if (event.type === 'step') {
    logs.push({ type: 'step', status: event.status, stepName: event.stepName });
    const live = getTaskLiveState(taskId);
    if (event.status === 'start') {
      live.stepProgress = 0;
      live.progressDetail = `${event.stepName} 0%`;
      updateTaskFromEvent(taskId, { status: 'processing', current_step: event.stepName });
    }
    if (event.status === 'complete') {
      delete live.stepProgress;
      delete live.progressDetail;
    }
  }

  trimTaskLogs(logs);
  renderTaskLogs(taskId);
}

function renderTaskLogs(taskId) {
  const logContainer = document.getElementById(`task-logs-${taskId}`);
  if (!logContainer) return;

  const logs = taskLogs.get(taskId) || [];
  if (logs.length === 0) return;

  let html = '';
  for (const entry of logs) {
    if (entry.type === 'log') {
      html += `<div class="log-line log-${escapeHtml(entry.level)}">${escapeHtml(entry.message)}</div>`;
    } else if (entry.type === 'step') {
      const icon = entry.status === 'start' ? '\u25b6' : entry.status === 'complete' ? '\u2713' : '\u2717';
      html += `<div class="log-line log-step">${icon} ${escapeHtml(entry.stepName)}</div>`;
    } else if (entry.type === 'stream_start') {
      html += `<div class="log-line log-stream-label">\u2500\u2500 AI \u751f\u6210: ${escapeHtml(entry.label)} \u2500\u2500</div>`;
    } else if (entry.type === 'stream_content') {
      html += `<div class="log-stream-content">${escapeHtml(entry.content)}</div>`;
    } else if (entry.type === 'stream_end') {
      html += `<div class="log-line log-stream-label">\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500</div>`;
    }
  }

  logContainer.innerHTML = html;
  logContainer.scrollTop = logContainer.scrollHeight;
}

function getTaskFolder(task) {
  if (task.work_dir) {
    const normalized = String(task.work_dir).replace(/\\/g, '/');
    return normalized.split('/').pop();
  }
  if (task.video_path) {
    const normalized = String(task.video_path).replace(/\\/g, '/');
    const parts = normalized.split('/');
    return parts.length > 1 ? parts[parts.length - 2] : '';
  }
  return '';
}

async function showTaskDetail(taskId) {
  try {
    const data = await requestJson(`${API_BASE}/tasks/${taskId}/status`);
    currentTaskDetailId = taskId;

    const { task, steps } = data;
    const modalBody = document.getElementById('modal-body');

    modalBody.innerHTML = `
      <div class="task-detail">
        <p><strong>\u89c6\u9891\u540d\u79f0:</strong> ${escapeHtml(task.videoName)}</p>
        <p><strong>\u72b6\u6001:</strong> <span class="task-status ${task.status}">${getStatusText(task.status)}</span></p>
        <p><strong>\u8fdb\u5ea6:</strong> ${Number(task.progress) || 0}%</p>
        ${task.errorMessage ? `<p class="error"><strong>\u9519\u8bef:</strong> ${escapeHtml(task.errorMessage)}</p>` : ''}
        ${task.workDir ? `<p><strong>\u5de5\u4f5c\u76ee\u5f55:</strong> ${escapeHtml(task.workDir)}</p>` : ''}
        <p><strong>\u8fd0\u884c\u6a21\u5f0f:</strong> ${escapeHtml(task.runMode || 'full')}</p>
        <p><strong>\u521b\u5efa\u65f6\u95f4:</strong> ${formatTime(task.createdAt)}</p>
        <p><strong>\u66f4\u65b0\u65f6\u95f4:</strong> ${formatTime(task.updatedAt)}</p>
      </div>
      <h4 class="detail-section-title">\u5904\u7406\u6b65\u9aa4</h4>
      <ul class="steps-list">
        ${steps.map((step) => renderStepItem(task, step)).join('')}
      </ul>
    `;

    document.getElementById('modal-title').textContent = '\u4efb\u52a1\u8be6\u60c5';
    taskModal.classList.add('active');
  } catch (err) {
    showNotification(`\u83b7\u53d6\u8be6\u60c5\u5931\u8d25: ${err.message}`, 'error');
  }
}

function renderStepItem(task, step) {
  const encodedStepKey = encodeURIComponent(step.stepKey);
  // HTML \u957f\u56fe\u6b65\u9aa4\u5b8c\u6210\u540e\uff0c\u63d0\u4f9b\u6d4f\u89c8\u5668\u7aef\u201c\u4e0b\u8f7d\u957f\u56fe\u201d\u515c\u5e95\uff08\u670d\u52a1\u5668\u65e0 Chromium \u65f6\u4e5f\u80fd\u51fa\u56fe\uff09
  const longImageBtn = (step.stepKey === 'html_article' && step.status === 'completed' && step.outputPath)
    ? `<button class="btn secondary mini" onclick="downloadLongImage('${encodeURIComponent(step.outputPath)}', this)">\u4e0b\u8f7d\u957f\u56fe</button>`
    : '';
  const actions = task.status === 'processing'
    ? ''
    : `
      <div class="step-actions">
        <button class="btn secondary mini" ${step.canResumeFromHere ? '' : 'disabled'} onclick="resumeFromStep('${task.id}', '${encodedStepKey}')">\u4ece\u8fd9\u91cc\u7ee7\u7eed</button>
        <button class="btn secondary mini" ${step.canRunStepOnly ? '' : 'disabled'} onclick="runStepOnly('${task.id}', '${encodedStepKey}')">\u53ea\u6267\u884c\u8fd9\u4e00\u6b65</button>
        <button class="btn primary mini" ${step.canRunStepOnly ? '' : 'disabled'} onclick="forceRerunStep('${task.id}', '${encodedStepKey}')">\u5f3a\u5236\u91cd\u8dd1\u8fd9\u4e00\u6b65</button>
        <button class="btn secondary mini" ${step.canResumeFromHere ? '' : 'disabled'} onclick="branchFromStep('${task.id}', '${encodedStepKey}')">\u4ece\u8fd9\u4e00\u6b65\u5206\u652f</button>
        ${longImageBtn}
      </div>
    `;

  return `
    <li class="step-item ${step.isInvalidated ? 'invalidated' : ''}">
      <div class="step-main">
        <span class="step-icon ${step.status}">${getStepIcon(step.status)}</span>
        <div class="step-content">
          <div class="step-header-row">
            <span class="step-name">${escapeHtml(step.name)}</span>
            <span class="step-status ${step.status}">${getStatusText(step.status)}</span>
          </div>
          <div class="step-meta">
            <span>stepKey: ${escapeHtml(step.stepKey)}</span>
            <span>\u5c1d\u8bd5: ${step.attemptCount || 0}</span>
            ${step.outputPath ? `<span>\u8f93\u51fa: ${escapeHtml(step.outputPath)}</span>` : ''}
            ${step.isInvalidated ? `<span class="step-invalidated">\u5df2\u5931\u6548</span>` : ''}
          </div>
          ${step.errorMessage ? `<p class="error step-error">${escapeHtml(step.errorMessage)}</p>` : ''}
          ${actions}
        </div>
      </div>
    </li>
  `;
}

async function resumeFromStep(taskId, encodedStepKey) {
  const stepKey = decodeURIComponent(encodedStepKey);
  await executeTask(taskId, {
    mode: 'resume',
    startFromStep: stepKey
  }, `\u5df2\u4ece ${stepKey} \u7ee7\u7eed`);
}

async function runStepOnly(taskId, encodedStepKey) {
  const stepKey = decodeURIComponent(encodedStepKey);
  await executeTask(taskId, {
    mode: 'step_only',
    startFromStep: stepKey,
    endAtStep: stepKey
  }, `\u5df2\u63d0\u4ea4 ${stepKey} \u5355\u6b65\u6267\u884c`);
}

async function forceRerunStep(taskId, encodedStepKey) {
  const stepKey = decodeURIComponent(encodedStepKey);
  await executeTask(taskId, {
    mode: 'step_only',
    startFromStep: stepKey,
    endAtStep: stepKey,
    forceSteps: [stepKey]
  }, `\u5df2\u63d0\u4ea4 ${stepKey} \u5f3a\u5236\u91cd\u8dd1`);
}

async function branchFromStep(taskId, encodedStepKey) {
  await branchTask(taskId, decodeURIComponent(encodedStepKey));
}

// 把 upload 下的绝对路径转成 /files 静态 URL（同源，可直接喂 iframe）
function toFilesUrl(absPath) {
  const norm = String(absPath || '').replace(/\\/g, '/');
  const idx = norm.toLowerCase().lastIndexOf('/upload/');
  if (idx < 0) return null;
  const rel = norm.slice(idx + '/upload/'.length);
  return '/files/' + rel.split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

// 懒加载本地 html2canvas（服务器 /vendor 提供，离线可用）
let _html2canvasPromise = null;
function ensureHtml2canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (_html2canvasPromise) return _html2canvasPromise;
  _html2canvasPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/html2canvas/html2canvas.min.js';
    s.onload = () => resolve(window.html2canvas);
    s.onerror = () => { _html2canvasPromise = null; reject(new Error('html2canvas 加载失败（服务器需 npm install）')); };
    document.head.appendChild(s);
  });
  return _html2canvasPromise;
}

// 浏览器端把「HTML长图」页面渲染成 PNG 长图并下载（服务器无 Chromium 时的兜底）
async function downloadLongImage(encodedPath, btn) {
  const abs = decodeURIComponent(encodedPath);
  const url = toFilesUrl(abs);
  if (!url) {
    showNotification('无法定位 HTML 文件地址', 'error');
    return;
  }

  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '生成中...'; }

  let iframe;
  try {
    const html2canvas = await ensureHtml2canvas();

    iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;left:-99999px;top:0;width:860px;height:1200px;border:0;background:#fff;';
    document.body.appendChild(iframe);
    await new Promise((res, rej) => {
      iframe.onload = () => res();
      iframe.onerror = () => rej(new Error('HTML 页面加载失败'));
      iframe.src = url;
    });

    const idoc = iframe.contentDocument;
    if (idoc.fonts && idoc.fonts.ready) {
      try { await idoc.fonts.ready; } catch (_) { /* ignore */ }
    }
    await new Promise((r) => setTimeout(r, 300));

    const fullHeight = Math.max(idoc.body.scrollHeight, idoc.documentElement.scrollHeight);
    iframe.style.height = `${fullHeight}px`;

    const canvas = await html2canvas(idoc.body, {
      width: 860,
      windowWidth: 860,
      height: fullHeight,
      windowHeight: fullHeight,
      scale: 2,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false
    });

    await new Promise((resolve) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          showNotification('长图导出失败', 'error');
          resolve();
          return;
        }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        const base = abs.replace(/\\/g, '/').split('/').pop().replace(/\.html?$/i, '');
        link.download = `${base || 'HTML长图'}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 5000);
        showNotification('长图已导出', 'success');
        resolve();
      }, 'image/png');
    });
  } catch (err) {
    showNotification(`下载长图失败: ${err.message}`, 'error');
  } finally {
    if (iframe) iframe.remove();
    if (btn) { btn.disabled = false; btn.textContent = original || '下载长图'; }
  }
}

async function showFiles(taskId) {
  const task = tasks.find((item) => item.id === taskId);
  const folder = task ? getTaskFolder(task) : '';

  if (!folder) {
    showNotification('\u672a\u627e\u5230\u5bf9\u5e94\u7684\u5de5\u4f5c\u76ee\u5f55', 'error');
    return;
  }

  try {
    const data = await requestJson(`${API_BASE}/files/content?path=${encodeURIComponent(folder)}`);
    const filesBody = document.getElementById('files-body');
    filesBody.innerHTML = renderFileBrowser(data.path, data.items);
    filesModal.classList.add('active');
  } catch (err) {
    showNotification(`\u83b7\u53d6\u6587\u4ef6\u5217\u8868\u5931\u8d25: ${err.message}`, 'error');
  }
}

function renderFileBrowser(relativePath, items) {
  return `
    <p><strong>\u8def\u5f84:</strong> ${escapeHtml(relativePath)}</p>
    <ul class="file-list">
      ${items.map((item) => {
        const encodedPath = encodeURIComponent(item.path);
        return `
          <li class="file-item" onclick="showFileContentByPath('${encodedPath}')">
            <span class="file-icon">${getFileIcon(item.name, item.type)}</span>
            <span class="file-name">${escapeHtml(item.name)}</span>
            ${item.type === 'file' ? `<span class="file-size">${formatSize(item.size)}</span>` : ''}
          </li>
        `;
      }).join('')}
    </ul>
  `;
}

async function showFileContentByPath(encodedPath) {
  const relativePath = decodeURIComponent(encodedPath);

  try {
    const data = await requestJson(`${API_BASE}/files/content?path=${encodeURIComponent(relativePath)}`);
    if (data.isDirectory) {
      document.getElementById('files-body').innerHTML = renderFileBrowser(data.path, data.items);
      return;
    }

    if (data.content !== undefined) {
      document.getElementById('content-title').textContent = data.name;
      document.getElementById('content-body').innerHTML = `<pre class="file-content">${escapeHtml(data.content)}</pre>`;
      contentModal.classList.add('active');
      return;
    }

    if (data.downloadUrl) {
      window.open(data.downloadUrl, '_blank');
    }
  } catch (err) {
    showNotification(`\u83b7\u53d6\u6587\u4ef6\u5185\u5bb9\u5931\u8d25: ${err.message}`, 'error');
  }
}

function startAutoRefresh() {
  if (refreshInterval) {
    clearInterval(refreshInterval);
  }

  refreshInterval = setInterval(async () => {
    const hasActiveTask = tasks.some((task) => task.status === 'processing');
    if (!hasActiveTask) return;

    await loadTasks();
    if (currentTaskDetailId && taskModal.classList.contains('active')) {
      await showTaskDetail(currentTaskDetailId);
    }
  }, 3000);
}

function getStatusText(status) {
  const map = {
    pending: '\u7b49\u5f85\u4e2d',
    processing: '\u5904\u7406\u4e2d',
    completed: '\u5df2\u5b8c\u6210',
    failed: '\u5931\u8d25',
    partial: '\u90e8\u5206\u5b8c\u6210',
    running: '\u6267\u884c\u4e2d'
  };
  return map[status] || status;
}

function getStepIcon(status) {
  const map = {
    pending: '\u25cb',
    running: '\u25cf',
    completed: '\u2713',
    failed: '\u2717'
  };
  return map[status] || '\u25cb';
}

function getFileIcon(filename, type) {
  if (type === 'directory') {
    return '\ud83d\udcc1';
  }

  const ext = filename.split('.').pop().toLowerCase();
  const map = {
    mp4: '\ud83c\udfac',
    mov: '\ud83c\udfac',
    avi: '\ud83c\udfac',
    mkv: '\ud83c\udfac',
    mp3: '\ud83c\udfb5',
    wav: '\ud83c\udfb5',
    srt: '\ud83d\udcdc',
    txt: '\ud83d\udcc4',
    md: '\ud83d\udcc4',
    html: '\ud83c\udf10',
    json: '\ud83d\udee0\ufe0f',
    png: '\ud83d\uddbc\ufe0f',
    jpg: '\ud83d\uddbc\ufe0f',
    jpeg: '\ud83d\uddbc\ufe0f'
  };
  return map[ext] || '\ud83d\udcc4';
}

function formatTime(value) {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN');
}

function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = Number(bytes);
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text || '';
  return div.innerHTML;
}

function showLoading(message) {
  console.log('Loading:', message);
}

function hideLoading() {
  console.log('Loading hidden');
}

let notificationTimer = null;

function showNotification(message, type = 'info') {
  const container = document.getElementById('notification-container');
  if (!container) {
    // Fallback
    if (type === 'error') alert(message);
    return;
  }

  const el = document.createElement('div');
  el.className = `notification notification-${type}`;
  el.textContent = message;
  container.appendChild(el);

  // Trigger animation
  requestAnimationFrame(() => {
    el.classList.add('notification-show');
  });

  setTimeout(() => {
    el.classList.remove('notification-show');
    el.classList.add('notification-hide');
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 400);
  }, 3000);
}

function showSuccess(message) {
  showNotification(message, 'success');
}

function showError(message) {
  showNotification(message, 'error');
}
