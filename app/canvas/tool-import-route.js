const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const {pipeline} = require('stream/promises');

const uploads = new WeakMap();
const invalid = message => Object.assign(new Error(message), {status: 400});
function assertNoToolUpload(manager) {
  if (uploads.has(manager)) throw Object.assign(new Error('已有工具安装包正在上传，请等待完成或取消'), {status: 409});
}
function noSymlinks(target) {
  const absolute = path.resolve(target), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw invalid('工具上传目录不能包含符号链接'); }
    catch (error) { if (error.code === 'ENOENT') break; throw error; }
  }
}
function uploadDirectory(manager) {
  if (typeof manager.rootDir !== 'string') throw new Error('工具管理目录未配置');
  const incoming = path.resolve(manager.rootDir, '.incoming');
  noSymlinks(incoming);
  fs.mkdirSync(incoming, {recursive: true});
  noSymlinks(incoming);
  const directory = path.join(incoming, crypto.randomUUID());
  fs.mkdirSync(directory);
  noSymlinks(directory);
  return {incoming, directory};
}
function cleanupUpload({incoming, directory}) {
  // Only delete the exact randomly generated direct child of .incoming.
  if (path.dirname(path.resolve(directory)) !== path.resolve(incoming)
    || !/^[a-f0-9-]{36}$/.test(path.basename(directory))) throw new Error('工具上传清理路径无效');
  noSymlinks(directory);
  fs.rmSync(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
}
function createToolImportHandler(getManager) {
  return (req, res, next) => {
    let manager, location;
    try {
      manager = getManager();
      const tool = manager.snapshot().tools.find(item => item.id === req.params.toolId);
      const sourceId = req.query.sourceId;
      if (!tool || !tool.supported || typeof sourceId !== 'string'
        || !tool.sources.some(source => source.id === sourceId)) throw invalid('请选择当前系统支持的工具与安装包版本');
      if (!req.is('multipart/form-data')) throw invalid('请使用文件表单上传本地安装包');
      assertNoToolUpload(manager);
      if (manager.active) throw Object.assign(new Error('已有工具正在部署，请完成或取消后再试'), {status: 409});
      location = uploadDirectory(manager);
    } catch (error) { next(error); return; }

    const reservation = {}, controller = new AbortController(), writes = new Set();
    uploads.set(manager, reservation);
    let transferred = false, finished = false;
    const release = () => { if (uploads.get(manager) === reservation) uploads.delete(manager); };
    const finish = async error => {
      if (finished) return;
      finished = true;
      req.removeListener('aborted', abort);
      await Promise.allSettled([...writes]);
      if (!transferred) {
        try { cleanupUpload(location); } catch (cleanupError) { error ||= cleanupError; }
      }
      release();
      if (error && !req.aborted) next(error);
    };
    const abort = () => {controller.abort(); void finish();};
    req.once('aborted', abort);
    const storage = {
      _handleFile(request, file, callback) {
        const destination = path.join(location.directory, crypto.randomUUID());
        const output = fs.createWriteStream(destination, {flags: 'wx'});
        const write = pipeline(file.stream, output, {signal: controller.signal});
        writes.add(write);
        write.then(() => callback(null, {path: destination, size: output.bytesWritten}), callback);
      },
      _removeFile(request, file, callback) { fs.unlink(file.path, error => callback(error?.code === 'ENOENT' ? null : error)); }
    };
    const receive = multer({storage, limits: {fileSize: 1024 * 1024 * 1024, files: 4, fields: 1, fieldSize: 100, parts: 6}}).array('files', 4);
    receive(req, res, async error => {
      if (finished) return;
      if (error) {
        if (error instanceof multer.MulterError) error = invalid(error.code === 'LIMIT_FILE_SIZE'
          ? '单个安装包不能超过 1 GiB' : '安装包最多 4 个文件，仅允许 files 与 sourceId 字段');
        else if (!error.status) error = invalid('本地安装包上传失败，请重新选择文件');
        await finish(error); return;
      }
      try {
        if (controller.signal.aborted || req.aborted) {await finish(); return;}
        if (!req.files?.length) throw invalid('请选择本地安装包文件');
        if (Object.keys(req.body || {}).some(key => key !== 'sourceId')
          || (req.body?.sourceId !== undefined && req.body.sourceId !== req.query.sourceId)) throw invalid('安装包来源字段与选择的版本不一致');
        const job = manager.importLocal(req.params.toolId, {sourceId: req.query.sourceId,
          files: req.files.map(({path: filePath, originalname, size}) => ({path: filePath, originalname, size})), uploadRoot: location.directory});
        transferred = true;
        await finish();
        res.status(202).json({job});
      } catch (error) {await finish(error);}
    });
  };
}
module.exports = {createToolImportHandler, assertNoToolUpload};
