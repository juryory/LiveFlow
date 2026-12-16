import { projectPath, request } from './api';

const abortError = () => new DOMException('上传已取消', 'AbortError');
const checkpointKey = (projectId, file) => `liveflow-upload:${projectId}:${encodeURIComponent(file.name)}:${file.size}:${file.lastModified}`;
const readCheckpoint = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { value ? localStorage.setItem(key, value) : localStorage.removeItem(key); } catch { /* Upload works without browser persistence. */ } };
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const abort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function sendChunk(url, chunk, signal, onProgress) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const done = (callback, value) => { signal.removeEventListener('abort', abort); callback(value); };
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 300000;
    xhr.upload.onprogress = (event) => onProgress(Math.min(chunk.size, event.loaded));
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status >= 200 && xhr.status < 300 && data) done(resolve, data);
      else done(reject, Object.assign(new Error(data?.error || `上传请求失败（${xhr.status}）`), {status: xhr.status, offset: data?.offset}));
    };
    xhr.onerror = () => done(reject, new Error('上传连接中断，请检查网络后重试'));
    xhr.ontimeout = () => done(reject, new Error('当前分片上传超时，请检查网络后重试'));
    xhr.onabort = () => done(reject, abortError());
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(chunk);
  });
}

/** Keep memory bounded to one Blob slice; progress includes the current chunk. */
export async function uploadFile(projectId, file, {signal, onProgress = () => {}, onSession = () => {}}) {
  const key = checkpointKey(projectId, file);
  const base = `${projectPath(projectId)}/uploads`;
  let session, uploadId = readCheckpoint(key);
  try {
    if (uploadId) {
      try { session = await request(`${base}/${encodeURIComponent(uploadId)}`, {signal}); }
      catch (error) { if (error.status !== 404) throw error; remember(key, null); uploadId = null; }
    }
    if (!session || session.status === 'cancelled') {
      session = await request(base, {method: 'POST', signal, body: JSON.stringify({name: file.name, size: file.size, lastModified: file.lastModified})});
      uploadId = session.id;
      remember(key, uploadId);
    }
    onSession(uploadId);
    if (session.status === 'completed' && session.asset) {
      remember(key, null); onProgress(file.size, 'completed'); return session.asset;
    }
    let offset = session.offset;
    const chunkSize = session.chunkSize;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size || !Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new Error('服务端上传进度无效');
    let failures = 0;
    onProgress(offset, offset ? 'resuming' : 'uploading');
    while (offset < file.size) {
      if (signal.aborted) throw abortError();
      const start = offset;
      const chunk = file.slice(start, Math.min(start + chunkSize, file.size));
      try {
        const result = await sendChunk(`/api/canvas${base}/${encodeURIComponent(uploadId)}?offset=${start}`, chunk, signal,
          (loaded) => onProgress(start + loaded, 'uploading'));
        if (!Number.isSafeInteger(result.offset) || result.offset <= offset || result.offset > file.size) throw new Error('服务端返回了无效的分片进度');
        offset = result.offset; failures = 0; onProgress(offset, 'uploading');
      } catch (error) {
        if (signal.aborted || error.name === 'AbortError') throw error;
        if (error.status && error.status < 500 && error.status !== 409) throw error;
        if (++failures > 3) throw error;
        onProgress(start, 'retrying');
        await delay(Math.min(800 * failures, 2400), signal);
        session = await request(`${base}/${encodeURIComponent(uploadId)}`, {signal});
        if (!Number.isSafeInteger(session.offset) || session.offset < 0 || session.offset > file.size) throw new Error('断点信息无效，请重新导入');
        offset = session.offset;
      }
    }
    onProgress(file.size, 'finalizing');
    const asset = await request(`${base}/${encodeURIComponent(uploadId)}/complete`, {method: 'POST', body: '{}', signal});
    remember(key, null); onProgress(file.size, 'completed'); return asset.asset || asset;
  } catch (error) {
    if (signal.aborted || error.name === 'AbortError') {
      remember(key, null);
      if (uploadId) {
        for (let attempt = 0; attempt < 4; attempt++) {
          try { await request(`${base}/${encodeURIComponent(uploadId)}`, {method: 'DELETE'}); break; }
          catch (cleanupError) { if (cleanupError.status !== 409) break; await new Promise(resolve => setTimeout(resolve, 250)); }
        }
      }
      throw abortError();
    }
    throw error;
  }
}
