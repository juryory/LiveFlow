const BASE = '/api/canvas';

export async function request(path, options = {}) {
  const headers = options.body instanceof FormData
    ? options.headers
    : { 'Content-Type': 'application/json', ...options.headers };
  const response = await fetch(BASE + path, { ...options, headers });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `服务请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  if (!data) throw new Error('工作台服务返回了无效数据，请确认后端已启动');
  return data;
}

export const projectPath = (id) => `/projects/${encodeURIComponent(id)}`;
export const unwrapProject = (value) => value.project || value;
export const assetContentUrl = (projectId, assetId) =>
  `${BASE}${projectPath(projectId)}/assets/${encodeURIComponent(assetId)}/content`;
export const assetArchiveUrl = (projectId, assetId) =>
  `${BASE}${projectPath(projectId)}/assets/${encodeURIComponent(assetId)}/archive.zip`;
export function projectArchiveUrl(projectId, {folderId, versionGroupId, directory} = {}) {
  const query = new URLSearchParams();
  if (folderId) query.set('folderId', folderId);
  if (versionGroupId) query.set('versionGroupId', versionGroupId);
  if (directory) query.set('directory', directory);
  return `${BASE}${projectPath(projectId)}/archive.zip${query.size ? `?${query}` : ''}`;
}

export function downloadProject(project, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || `${project.name || 'LiveFlow'}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
