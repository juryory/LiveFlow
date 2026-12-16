const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const {Transform} = require('stream');
const {pipeline} = require('stream/promises');
const {validId, fail} = require('./graph');

const MAX_FILE_SIZE = 32 * 1024 * 1024 * 1024;
const CHUNK_SIZE = 8 * 1024 * 1024;

function uploadError(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), {status, ...extra});
}

function diskError(error) {
  if (['ENOSPC', 'EDQUOT'].includes(error.code)) {
    return uploadError('服务器磁盘空间不足，请清理空间后重试；已完成的分片仍会保留', 507);
  }
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
    return uploadError('服务器无法写入上传目录，请检查目录权限后重试', 500);
  }
  return error;
}

class UploadManager {
  constructor(service, {maxFileSize = MAX_FILE_SIZE, chunkSize = CHUNK_SIZE} = {}) {
    this.service = service;
    if (!Number.isSafeInteger(maxFileSize) || maxFileSize <= 0 || !Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
      throw new Error('上传大小配置无效');
    }
    this.maxFileSize = maxFileSize;
    this.chunkSize = chunkSize;
    this.locks = new Set();
  }

  paths(projectId, id) {
    if (!validId(id)) fail('上传任务标识无效');
    const projectRoot = path.resolve(this.service.projectDir(projectId));
    const directory = path.join(projectRoot, '.uploads');
    const manifest = path.join(directory, `${id}.json`);
    const partial = path.join(directory, `${id}.part`);
    // IDs and all disk names are server-generated or strictly validated.
    for (const file of [manifest, partial]) {
      const relative = path.relative(projectRoot, file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) fail('上传路径无效');
    }
    return {projectRoot, directory, manifest, partial};
  }

  save(projectId, state) {
    const {manifest} = this.paths(projectId, state.id);
    const temporary = `${manifest}.tmp-${randomUUID()}`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(state), {encoding: 'utf8', flag: 'wx'});
      fs.renameSync(temporary, manifest);
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch (_) { /* best effort */ }
      throw diskError(error);
    }
  }

  describe(state) {
    return {id: state.id, name: state.name, offset: state.offset, size: state.size,
      chunkSize: state.chunkSize, status: state.status, ...(state.asset ? {asset: state.asset} : {})};
  }

  finalPath(projectId, state) {
    return this.service.resolvePath(projectId, state.finalRelativePath);
  }

  load(projectId, id) {
    this.service.get(projectId);
    const paths = this.paths(projectId, id);
    let state;
    try { state = JSON.parse(fs.readFileSync(paths.manifest, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') throw uploadError('上传任务不存在或已被清理，请重新选择文件', 404);
      throw error;
    }
    if (state.id !== id || state.projectId !== projectId
      || !Number.isSafeInteger(state.offset) || state.offset < 0 || state.offset > state.size) {
      throw uploadError('上传记录已损坏，请重新选择文件上传', 409);
    }
    return {state, paths};
  }

  begin(projectId, {name, size, lastModified} = {}) {
    this.service.idle(projectId);
    if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\x00-\x1f\\/]/.test(name)) fail('请选择有效的文件，文件名不能包含目录');
    this.service.classify(name);
    if (!Number.isSafeInteger(size) || size <= 0) fail('文件大小无效，请选择非空文件');
    if (size > this.maxFileSize) throw uploadError(`文件超过 ${this.maxFileSize / (1024 ** 3)} GB 限制，请压缩或分段后上传`, 413);
    if (lastModified !== undefined && (!Number.isSafeInteger(lastModified) || lastModified < 0)) fail('文件修改时间无效，请重新选择文件');
    const id = randomUUID();
    const paths = this.paths(projectId, id);
    const state = {id, projectId, name, size, lastModified: lastModified ?? null, offset: 0,
      chunkSize: this.chunkSize, status: 'uploading', createdAt: new Date().toISOString(),
      finalRelativePath: path.join('assets', `${id}${path.extname(name).toLowerCase()}`)};
    try {
      fs.mkdirSync(paths.directory, {recursive: true});
      fs.writeFileSync(paths.partial, '', {flag: 'wx'});
      this.save(projectId, state);
      return this.describe(state);
    } catch (error) {
      try { fs.unlinkSync(paths.partial); } catch (_) { /* best effort */ }
      throw diskError(error);
    }
  }

  reconcile(projectId, state, paths) {
    if (state.status !== 'uploading') return;
    const file = fs.existsSync(paths.partial) ? paths.partial : this.finalPath(projectId, state);
    let stats;
    try { stats = fs.statSync(file); }
    catch (error) {
      if (error.code === 'ENOENT') throw uploadError('上传临时文件不存在，请取消此任务后重新上传', 409, {offset: state.offset});
      throw error;
    }
    if (stats.size < state.offset) throw uploadError('上传文件与记录不一致，请重新上传', 409, {offset: state.offset});
    // A process interruption may leave an uncommitted tail. Never count it as
    // uploaded; only a chunk whose manifest committed may advance the offset.
    if (stats.size > state.offset) fs.truncateSync(file, state.offset);
  }

  get(projectId, id) {
    const {state, paths} = this.load(projectId, id);
    if (state.status === 'completed' && !this.service.get(projectId).assets.some(asset => asset.id === state.asset?.id)) {
      throw uploadError('此上传对应的素材已删除，请重新上传文件', 404);
    }
    if (!this.locks.has(`${projectId}:${id}`)) this.reconcile(projectId, state, paths);
    return this.describe(state);
  }

  lock(projectId, id, state) {
    const key = `${projectId}:${id}`;
    if (this.locks.has(key)) throw uploadError('此分片正在写入，请稍后重试', 409, {offset: state.offset});
    this.locks.add(key);
    return key;
  }

  async writeChunk(projectId, id, offset, readable, contentLength) {
    this.service.idle(projectId);
    const {state, paths} = this.load(projectId, id);
    const key = this.lock(projectId, id, state);
    let writing = false;
    try {
      if (state.status !== 'uploading') throw uploadError('上传任务已结束，请检查任务状态', 409, {offset: state.offset});
      if (!Number.isSafeInteger(offset) || offset < 0 || offset !== state.offset) {
        throw uploadError('上传进度已变化，请查询最新进度后重试', 409, {offset: state.offset});
      }
      this.reconcile(projectId, state, paths);
      if (!fs.existsSync(paths.partial)) throw uploadError('文件已接收完毕，请完成上传', 409, {offset: state.offset});
      const remaining = state.size - state.offset;
      if (remaining <= 0) throw uploadError('文件已接收完毕，请完成上传', 409, {offset: state.offset});
      const declared = contentLength === undefined ? null : Number(contentLength);
      if (declared !== null && (!Number.isSafeInteger(declared) || declared <= 0)) fail('分片大小无效');
      const limit = Math.min(state.chunkSize, remaining);
      if (declared !== null && declared > limit) throw uploadError('分片超过允许大小，请使用服务端指定的分片大小重试', 413, {offset: state.offset});
      let received = 0;
      const bounded = new Transform({transform(chunk, encoding, callback) {
        received += chunk.length;
        if (received > limit || (declared !== null && received > declared)) {
          callback(uploadError('分片长度不符或超过限制，请查询进度后重试', 413, {offset: state.offset}));
        } else callback(null, chunk);
      }});
      const destination = fs.createWriteStream(paths.partial, {flags: 'r+', start: offset});
      writing = true;
      await pipeline(readable, bounded, destination);
      if (!received || (declared !== null && received !== declared)) throw uploadError('分片未完整接收，请重试当前分片', 400, {offset: state.offset});
      // Flush completed bytes before persisting the resume point.
      const fd = fs.openSync(paths.partial, 'r+');
      try { fs.fdatasyncSync(fd); } finally { fs.closeSync(fd); }
      const updated = {...state, offset: offset + received, updatedAt: new Date().toISOString()};
      this.save(projectId, updated);
      writing = false;
      return this.describe(updated);
    } catch (error) {
      if (writing) {
        try { fs.truncateSync(paths.partial, state.offset); }
        catch (rollbackError) { throw diskError(rollbackError); }
      }
      if (['ERR_STREAM_PREMATURE_CLOSE', 'ABORT_ERR', 'ECONNRESET'].includes(error.code)) {
        throw uploadError('连接中断，已保留完成的分片，请恢复上传', 400, {offset: state.offset});
      }
      throw diskError(error);
    } finally { this.locks.delete(key); }
  }

  complete(projectId, id) {
    const {state, paths} = this.load(projectId, id);
    const key = this.lock(projectId, id, state);
    try {
      if (state.status === 'completed') {
        // A completed upload remembers its old asset for retry idempotency.
        // Asset deletion must not resurrect that cached record later.
        const asset = this.service.get(projectId).assets.find(item => item.id === state.asset?.id);
        if (!asset) throw uploadError('此上传对应的素材已删除，请重新上传文件', 404);
        return asset;
      }
      if (state.status === 'cancelled') throw uploadError('上传任务已取消，请重新选择文件', 409);
      const project = this.service.idle(projectId);
      if (state.offset !== state.size) throw uploadError('文件尚未上传完成，请继续上传剩余分片', 409, {offset: state.offset});
      const finalPath = this.finalPath(projectId, state);
      const currentPath = fs.existsSync(paths.partial) ? paths.partial : finalPath;
      if (fs.statSync(currentPath).size !== state.size) throw uploadError('文件长度校验失败，请重新上传', 409, {offset: state.offset});
      fs.mkdirSync(path.dirname(finalPath), {recursive: true});
      // Same filesystem rename: a 12 GB upload never needs another 12 GB copy.
      if (currentPath !== finalPath) fs.renameSync(currentPath, finalPath);
      // If the previous response or manifest write was interrupted after
      // addFile persisted, re-use that asset instead of registering twice.
      const relative = path.relative(this.service.projectDir(projectId), finalPath);
      const asset = project.assets.find(item => item.relativePath === relative)
        || this.service.addFile(projectId, {path: finalPath, originalname: state.name, size: state.size});
      this.save(projectId, {...state, status: 'completed', asset, completedAt: new Date().toISOString()});
      return asset;
    } catch (error) {
      // Keep the partial or final file on any registration failure. Re-running
      // complete after a concurrent workflow or disk issue can recover it.
      throw diskError(error);
    } finally { this.locks.delete(key); }
  }

  cancel(projectId, id) {
    const {state, paths} = this.load(projectId, id);
    const key = this.lock(projectId, id, state);
    try {
      if (state.status === 'completed') return this.describe(state);
      const project = this.service.get(projectId);
      const finalPath = this.finalPath(projectId, state);
      const relative = path.relative(this.service.projectDir(projectId), finalPath);
      const registered = project.assets.find(item => item.relativePath === relative);
      if (registered) {
        const completed = {...state, status: 'completed', asset: registered};
        this.save(projectId, completed);
        return this.describe(completed);
      }
      // Mark cancelled before deletion: retries clean either named file if
      // process shutdown or a disk error interrupts cleanup.
      const cancelled = {...state, status: 'cancelled', offset: 0};
      const removeFiles = () => {
        for (const file of [paths.partial, finalPath]) {
          try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
      };
      try { this.save(projectId, cancelled); }
      catch (error) {
        // A full disk must not prevent cancelling the very upload consuming
        // that space. Free its unregistered bytes and retry the small manifest.
        if (error.status !== 507) throw error;
        removeFiles();
        this.save(projectId, cancelled);
      }
      removeFiles();
      return this.describe(cancelled);
    } catch (error) { throw diskError(error); }
    finally { this.locks.delete(key); }
  }
}

module.exports = {UploadManager, MAX_FILE_SIZE, CHUNK_SIZE};
