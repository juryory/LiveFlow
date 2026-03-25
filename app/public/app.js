/**
 * LiveFlow 前端逻辑
 */

// API基础路径
const API_BASE = '/api';

// 状态
let tasks = [];
let refreshInterval = null;

// DOM元素
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('file-input');
const urlInput = document.getElementById('url-input');
const urlBtn = document.getElementById('url-btn');
const tasksList = document.getElementById('tasks-list');
const taskModal = document.getElementById('task-modal');
const filesModal = document.getElementById('files-modal');
const contentModal = document.getElementById('content-modal');

// 初始化
document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initDropzone();
  initUrlUpload();
  initModals();
  loadTasks();
  startAutoRefresh();
});

/**
 * 初始化标签页
 */
function initTabs() {
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabContents = document.querySelectorAll('.tab-content');

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;

      tabBtns.forEach(b => b.classList.remove('active'));
      tabContents.forEach(c => c.classList.remove('active'));

      btn.classList.add('active');
      document.getElementById(`${tab}-tab`).classList.add('active');
    });
  });
}

/**
 * 初始化拖拽上传
 */
function initDropzone() {
  dropzone.addEventListener('click', () => fileInput.click());

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      uploadFile(files[0]);
    }
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) {
      uploadFile(fileInput.files[0]);
    }
  });
}

/**
 * 上传文件
 */
async function uploadFile(file) {
  const formData = new FormData();
  formData.append('video', file);

  try {
    showLoading('正在上传...');
    const response = await fetch(`${API_BASE}/upload`, {
      method: 'POST',
      body: formData
    });

    const data = await response.json();

    if (data.success) {
      showSuccess('上传成功');
      loadTasks();
      startWorkflow(data.taskId);
    } else {
      showError(data.error || '上传失败');
    }
  } catch (err) {
    showError('上传失败: ' + err.message);
  } finally {
    hideLoading();
  }
}

/**
 * 初始化URL下载
 */
function initUrlUpload() {
  urlBtn.addEventListener('click', downloadFromUrl);
  urlInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') downloadFromUrl();
  });
}

/**
 * 从URL下载
 */
async function downloadFromUrl() {
  const url = urlInput.value.trim();
  if (!url) {
    showError('请输入URL');
    return;
  }

  try {
    showLoading('正在下载...');
    const response = await fetch(`${API_BASE}/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });

    const data = await response.json();

    if (data.success) {
      showSuccess('下载成功');
      urlInput.value = '';
      loadTasks();
      startWorkflow(data.taskId);
    } else {
      showError(data.error || '下载失败');
    }
  } catch (err) {
    showError('下载失败: ' + err.message);
  } finally {
    hideLoading();
  }
}

/**
 * 启动工作流
 */
async function startWorkflow(taskId) {
  try {
    const response = await fetch(`${API_BASE}/tasks/${taskId}/start`, {
      method: 'POST'
    });
    const data = await response.json();

    if (data.success) {
      showSuccess('工作流已启动');
      loadTasks();
    } else {
      showError(data.error || '启动失败');
    }
  } catch (err) {
    showError('启动失败: ' + err.message);
  }
}

/**
 * 加载任务列表
 */
async function loadTasks() {
  try {
    const response = await fetch(`${API_BASE}/tasks`);
    const data = await response.json();

    if (data.success) {
      tasks = data.tasks;
      renderTasks();
    }
  } catch (err) {
    console.error('加载任务失败:', err);
  }
}

/**
 * 渲染任务列表
 */
function renderTasks() {
  if (tasks.length === 0) {
    tasksList.innerHTML = '<p class="empty-message">暂无任务</p>';
    return;
  }

  tasksList.innerHTML = tasks.map(task => {
    const statusClass = task.status;
    const statusText = getStatusText(task.status);
    const progress = task.progress || 0;

    return `
      <div class="task-card" data-id="${task.id}">
        <div class="task-header">
          <span class="task-name">${escapeHtml(task.video_name)}</span>
          <span class="task-status ${statusClass}">${statusText}</span>
        </div>
        <div class="task-info">
          <span>创建时间: ${formatTime(task.created_at)}</span>
          ${task.current_step ? `<span>当前步骤: ${task.current_step}</span>` : ''}
        </div>
        <div class="task-progress">
          <div class="progress-bar">
            <div class="progress-fill" style="width: ${progress}%"></div>
          </div>
        </div>
        <div class="task-actions">
          <button class="btn secondary" onclick="showTaskDetail('${task.id}')">详情</button>
          ${task.status === 'completed' ? `<button class="btn primary" onclick="showFiles('${task.id}')">文件</button>` : ''}
          ${task.status === 'pending' ? `<button class="btn success" onclick="startWorkflow('${task.id}')">启动</button>` : ''}
          ${task.status === 'failed' ? `<button class="btn primary" onclick="retryTask('${task.id}')">重试</button>` : ''}
          ${task.status === 'processing' ? `<button class="btn danger" onclick="cancelTask('${task.id}')">取消</button>` : ''}
          <button class="btn danger" onclick="deleteTask('${task.id}')">删除</button>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * 显示任务详情
 */
async function showTaskDetail(taskId) {
  try {
    const response = await fetch(`${API_BASE}/tasks/${taskId}/status`);
    const data = await response.json();

    if (data.success) {
      const { task, steps } = data;

      const modalBody = document.getElementById('modal-body');
      modalBody.innerHTML = `
        <div class="task-detail">
          <p><strong>视频名称:</strong> ${escapeHtml(task.videoName)}</p>
          <p><strong>状态:</strong> <span class="task-status ${task.status}">${getStatusText(task.status)}</span></p>
          <p><strong>进度:</strong> ${task.progress}%</p>
          ${task.errorMessage ? `<p class="error"><strong>错误:</strong> ${escapeHtml(task.errorMessage)}</p>` : ''}
          <p><strong>创建时间:</strong> ${formatTime(task.createdAt)}</p>
          <p><strong>更新时间:</strong> ${formatTime(task.updatedAt)}</p>
        </div>
        <h4 style="margin-top: 20px;">处理步骤</h4>
        <ul class="steps-list">
          ${steps.map(step => `
            <li class="step-item">
              <span class="step-icon ${step.status}">${getStepIcon(step.status)}</span>
              <span class="step-name">${step.name}</span>
              <span class="step-status ${step.status}">${getStatusText(step.status)}</span>
            </li>
          `).join('')}
        </ul>
      `;

      document.getElementById('modal-title').textContent = '任务详情';
      taskModal.classList.add('active');
    }
  } catch (err) {
    showError('获取详情失败: ' + err.message);
  }
}

/**
 * 显示文件列表
 */
async function showFiles(taskId) {
  try {
    const response = await fetch(`${API_BASE}/files`);
    const data = await response.json();

    if (data.success) {
      // 找到对应的文件夹
      const task = tasks.find(t => t.id === taskId);
      const folder = data.folders.find(f => {
        // 根据时间戳匹配
        return task && f.name.startsWith(task.id.substring(0, 8));
      });

      if (!folder) {
        showError('未找到对应的文件夹');
        return;
      }

      const filesBody = document.getElementById('files-body');
      filesBody.innerHTML = `
        <p><strong>文件夹:</strong> ${folder.name}</p>
        <ul class="file-list">
          ${folder.files.map(file => `
            <li class="file-item" onclick="showFileContent('${folder.name}', '${file.name}')">
              <span class="file-icon">${getFileIcon(file.name)}</span>
              <span class="file-name">${escapeHtml(file.name)}</span>
              ${file.type === 'file' ? `<span class="file-size">${formatSize(getFileSize(folder.name, file.name))}</span>` : ''}
            </li>
          `).join('')}
        </ul>
      `;

      filesModal.classList.add('active');
    }
  } catch (err) {
    showError('获取文件列表失败: ' + err.message);
  }
}

/**
 * 显示文件内容
 */
async function showFileContent(folder, filename) {
  try {
    const response = await fetch(`${API_BASE}/files/${folder}/${filename}`);
    const data = await response.json();

    if (data.success) {
      if (data.isDirectory) {
        // 显示目录内容
        const filesBody = document.getElementById('files-body');
        filesBody.innerHTML = `
          <p><strong>路径:</strong> ${data.path}</p>
          <ul class="file-list">
            ${data.items.map(item => `
              <li class="file-item" onclick="showFileContent('${folder}', '${item.name}')">
                <span class="file-icon">${getFileIcon(item.name)}</span>
                <span class="file-name">${escapeHtml(item.name)}</span>
              </li>
            `).join('')}
          </ul>
        `;
      } else if (data.content) {
        // 显示文本内容
        document.getElementById('content-title').textContent = data.name;
        document.getElementById('content-body').innerHTML = `
          <pre class="file-content">${escapeHtml(data.content)}</pre>
        `;
        contentModal.classList.add('active');
      } else if (data.downloadUrl) {
        // 下载文件
        window.open(data.downloadUrl, '_blank');
      }
    }
  } catch (err) {
    showError('获取文件内容失败: ' + err.message);
  }
}

/**
 * 重试任务
 */
async function retryTask(taskId) {
  try {
    const response = await fetch(`${API_BASE}/tasks/${taskId}/retry`, {
      method: 'POST'
    });
    const data = await response.json();

    if (data.success) {
      showSuccess('任务已重新启动');
      loadTasks();
    } else {
      showError(data.error || '重试失败');
    }
  } catch (err) {
    showError('重试失败: ' + err.message);
  }
}

/**
 * 取消任务
 */
async function cancelTask(taskId) {
  if (!confirm('确定要取消这个任务吗？')) return;

  try {
    const response = await fetch(`${API_BASE}/tasks/${taskId}/cancel`, {
      method: 'POST'
    });
    const data = await response.json();

    if (data.success) {
      showSuccess('任务已取消');
      loadTasks();
    } else {
      showError(data.error || '取消失败');
    }
  } catch (err) {
    showError('取消失败: ' + err.message);
  }
}

/**
 * 删除任务
 */
async function deleteTask(taskId) {
  if (!confirm('确定要删除这个任务吗？')) return;

  try {
    const response = await fetch(`${API_BASE}/tasks/${taskId}`, {
      method: 'DELETE'
    });
    const data = await response.json();

    if (data.success) {
      showSuccess('任务已删除');
      loadTasks();
    } else {
      showError(data.error || '删除失败');
    }
  } catch (err) {
    showError('删除失败: ' + err.message);
  }
}

/**
 * 初始化模态框
 */
function initModals() {
  document.getElementById('close-modal').addEventListener('click', () => {
    taskModal.classList.remove('active');
  });

  document.getElementById('close-files-modal').addEventListener('click', () => {
    filesModal.classList.remove('active');
  });

  document.getElementById('close-content-modal').addEventListener('click', () => {
    contentModal.classList.remove('active');
  });

  // 点击背景关闭
  [taskModal, filesModal, contentModal].forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        modal.classList.remove('active');
      }
    });
  });
}

/**
 * 自动刷新
 */
function startAutoRefresh() {
  if (refreshInterval) clearInterval(refreshInterval);

  refreshInterval = setInterval(() => {
    // 如果有处理中的任务，刷新列表
    const hasProcessing = tasks.some(t => t.status === 'processing');
    if (hasProcessing) {
      loadTasks();
    }
  }, 3000);
}

/**
 * 辅助函数
 */
function getStatusText(status) {
  const map = {
    pending: '等待中',
    processing: '处理中',
    completed: '已完成',
    failed: '失败'
  };
  return map[status] || status;
}

function getStepIcon(status) {
  const map = {
    pending: '○',
    running: '◐',
    completed: '●',
    failed: '✗'
  };
  return map[status] || '○';
}

function getFileIcon(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  const map = {
    mp4: '🎬',
    mp3: '🎵',
    srt: '📝',
    txt: '📄',
    md: '📝',
    json: '📋',
    png: '🖼️',
    jpg: '🖼️'
  };
  return map[ext] || '📄';
}

function formatTime(isoString) {
  if (!isoString) return '-';
  const date = new Date(isoString);
  return date.toLocaleString('zh-CN');
}

function formatSize(bytes) {
  if (!bytes) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return bytes.toFixed(i > 0 ? 1 : 0) + units[i];
}

function getFileSize(folder, filename) {
  // 这里简化处理，实际需要从API获取
  return null;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function showLoading(message) {
  // 简化实现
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