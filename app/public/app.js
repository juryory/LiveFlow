/**
 * LiveFlow frontend app logic.
 */

const API_BASE = '/api';

let tasks = [];
let refreshInterval = null;
let currentTaskDetailId = null;

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('file-input');
const urlInput = document.getElementById('url-input');
const urlBtn = document.getElementById('url-btn');
const tasksList = document.getElementById('tasks-list');
const taskModal = document.getElementById('task-modal');
const filesModal = document.getElementById('files-modal');
const contentModal = document.getElementById('content-modal');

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
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    if (event.dataTransfer.files.length > 0) {
      uploadFile(event.dataTransfer.files[0]);
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      uploadFile(fileInput.files[0]);
    }
  });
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

  [taskModal, filesModal, contentModal].forEach((modal) => {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) {
        if (modal === taskModal) {
          currentTaskDetailId = null;
        }
        modal.classList.remove('active');
      }
    });
  });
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

async function uploadFile(file) {
  const formData = new FormData();
  formData.append('video', file);

  try {
    showLoading('\u6b63\u5728\u4e0a\u4f20...');
    const data = await requestJson(`${API_BASE}/upload`, {
      method: 'POST',
      body: formData
    });
    showSuccess('\u4e0a\u4f20\u6210\u529f');
    await loadTasks();
    await startWorkflow(data.taskId);
  } catch (err) {
    showError(`\u4e0a\u4f20\u5931\u8d25: ${err.message}`);
  } finally {
    hideLoading();
  }
}

async function downloadFromUrl() {
  const url = urlInput.value.trim();
  if (!url) {
    showError('\u8bf7\u8f93\u5165 URL');
    return;
  }

  try {
    showLoading('\u6b63\u5728\u4e0b\u8f7d...');
    const data = await requestJson(`${API_BASE}/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    showSuccess('\u4e0b\u8f7d\u6210\u529f');
    urlInput.value = '';
    await loadTasks();
    await startWorkflow(data.taskId);
  } catch (err) {
    showError(`\u4e0b\u8f7d\u5931\u8d25: ${err.message}`);
  } finally {
    hideLoading();
  }
}

async function startWorkflow(taskId) {
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/start`, { method: 'POST' });
    showSuccess('\u5de5\u4f5c\u6d41\u5df2\u542f\u52a8');
    await loadTasks();
    if (currentTaskDetailId === taskId) {
      await showTaskDetail(taskId);
    }
  } catch (err) {
    showError(`\u542f\u52a8\u5931\u8d25: ${err.message}`);
  }
}

async function executeTask(taskId, payload, successMessage) {
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    showSuccess(successMessage || '\u6267\u884c\u8bf7\u6c42\u5df2\u63d0\u4ea4');
    await loadTasks();
    currentTaskDetailId = taskId;
    await showTaskDetail(taskId);
  } catch (err) {
    showError(err.message);
  }
}

async function retryTask(taskId) {
  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/retry`, { method: 'POST' });
    showSuccess('\u4efb\u52a1\u5df2\u91cd\u65b0\u542f\u52a8');
    await loadTasks();
    if (currentTaskDetailId === taskId) {
      await showTaskDetail(taskId);
    }
  } catch (err) {
    showError(`\u91cd\u8bd5\u5931\u8d25: ${err.message}`);
  }
}

async function cancelTask(taskId) {
  if (!confirm('\u786e\u5b9a\u8981\u53d6\u6d88\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f')) return;

  try {
    await requestJson(`${API_BASE}/tasks/${taskId}/cancel`, { method: 'POST' });
    showSuccess('\u4efb\u52a1\u5df2\u53d6\u6d88');
    await loadTasks();
    if (currentTaskDetailId === taskId) {
      await showTaskDetail(taskId);
    }
  } catch (err) {
    showError(`\u53d6\u6d88\u5931\u8d25: ${err.message}`);
  }
}

async function deleteTask(taskId) {
  if (!confirm('\u786e\u5b9a\u8981\u5220\u9664\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f')) return;

  try {
    await requestJson(`${API_BASE}/tasks/${taskId}`, { method: 'DELETE' });
    showSuccess('\u4efb\u52a1\u5df2\u5220\u9664');
    if (currentTaskDetailId === taskId) {
      currentTaskDetailId = null;
      taskModal.classList.remove('active');
    }
    await loadTasks();
  } catch (err) {
    showError(`\u5220\u9664\u5931\u8d25: ${err.message}`);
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

function renderTasks() {
  if (tasks.length === 0) {
    tasksList.innerHTML = '<p class="empty-message">\u6682\u65e0\u4efb\u52a1</p>';
    return;
  }

  tasksList.innerHTML = tasks.map((task) => {
    const taskFolder = getTaskFolder(task);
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
            <div class="progress-fill" style="width: ${Number(task.progress) || 0}%"></div>
          </div>
        </div>
        <div class="task-actions">
          <button class="btn secondary" onclick="showTaskDetail('${task.id}')">\u8be6\u60c5</button>
          ${taskFolder ? `<button class="btn secondary" onclick="showFiles('${task.id}')">\u6587\u4ef6</button>` : ''}
          ${task.status === 'pending' ? `<button class="btn success" onclick="startWorkflow('${task.id}')">\u542f\u52a8</button>` : ''}
          ${task.status === 'partial' ? `<button class="btn success" onclick="startWorkflow('${task.id}')">\u7ee7\u7eed</button>` : ''}
          ${task.status === 'failed' ? `<button class="btn primary" onclick="retryTask('${task.id}')">\u91cd\u8bd5</button>` : ''}
          ${task.status === 'processing' ? `<button class="btn danger" onclick="cancelTask('${task.id}')">\u53d6\u6d88</button>` : ''}
          <button class="btn danger" onclick="deleteTask('${task.id}')">\u5220\u9664</button>
        </div>
      </div>
    `;
  }).join('');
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
    showError(`\u83b7\u53d6\u8be6\u60c5\u5931\u8d25: ${err.message}`);
  }
}

function renderStepItem(task, step) {
  const encodedStepKey = encodeURIComponent(step.stepKey);
  const actions = task.status === 'processing'
    ? ''
    : `
      <div class="step-actions">
        <button class="btn secondary mini" ${step.canResumeFromHere ? '' : 'disabled'} onclick="resumeFromStep('${task.id}', '${encodedStepKey}')">\u4ece\u8fd9\u91cc\u7ee7\u7eed</button>
        <button class="btn secondary mini" ${step.canRunStepOnly ? '' : 'disabled'} onclick="runStepOnly('${task.id}', '${encodedStepKey}')">\u53ea\u6267\u884c\u8fd9\u4e00\u6b65</button>
        <button class="btn primary mini" ${step.canRunStepOnly ? '' : 'disabled'} onclick="forceRerunStep('${task.id}', '${encodedStepKey}')">\u5f3a\u5236\u91cd\u8dd1\u8fd9\u4e00\u6b65</button>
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

async function showFiles(taskId) {
  const task = tasks.find((item) => item.id === taskId);
  const folder = task ? getTaskFolder(task) : '';

  if (!folder) {
    showError('\u672a\u627e\u5230\u5bf9\u5e94\u7684\u5de5\u4f5c\u76ee\u5f55');
    return;
  }

  try {
    const data = await requestJson(`${API_BASE}/files/content?path=${encodeURIComponent(folder)}`);
    const filesBody = document.getElementById('files-body');
    filesBody.innerHTML = renderFileBrowser(data.path, data.items);
    filesModal.classList.add('active');
  } catch (err) {
    showError(`\u83b7\u53d6\u6587\u4ef6\u5217\u8868\u5931\u8d25: ${err.message}`);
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
    showError(`\u83b7\u53d6\u6587\u4ef6\u5185\u5bb9\u5931\u8d25: ${err.message}`);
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

function showSuccess(message) {
  alert(message);
}

function showError(message) {
  alert(message);
}
