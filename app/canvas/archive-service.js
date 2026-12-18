const fs = require('fs');
const path = require('path');
const {Readable} = require('stream');
const archiver = require('archiver');

const fail = (message, status = 400) => {throw Object.assign(new Error(message), {status});};
const inside = (root, target) => {const relative = path.relative(root, target); return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);};
function noSymlinks(target) {
  const absolute = path.resolve(target), parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) fail('文件路径不能包含符号链接');
  }
}
function safeComponent(value, fallback = '未命名文件') {
  let name = String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!name || name === '.' || name === '..') name = fallback;
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  let result = '';
  for (const character of name) {
    if (Buffer.byteLength(result + character) > 230) break;
    result += character;
  }
  return result || fallback;
}
function validatePath(service, projectId, relativePath, directory) {
  const root = path.resolve(service.projectDir(projectId));
  const target = service.resolvePath(projectId, relativePath);
  noSymlinks(root); noSymlinks(target);
  const realRoot = fs.realpathSync(root), realTarget = fs.realpathSync(target);
  if (!inside(realRoot, realTarget)) fail('文件不在当前项目目录内');
  const stats = fs.lstatSync(target);
  if (directory ? !stats.isDirectory() : !stats.isFile()) fail('文件记录与实际文件类型不一致');
  return {path: target, stats, root};
}
function memberName(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || /[\\:\u0000-\u001f]/.test(value)) fail('请选择集合内的文件');
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) fail('集合文件路径无效');
  return parts.join(path.sep);
}
function collectionFiles(service, projectId, asset) {
  if (!asset.collection) fail('此素材不是文件集合');
  const directory = validatePath(service, projectId, asset.relativePath, true);
  const files = [];
  const walk = (absolute, prefix = '') => {
    for (const entry of fs.readdirSync(absolute, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const target = path.join(absolute, entry.name), name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stats = fs.lstatSync(target);
      if (stats.isSymbolicLink()) fail('集合内不能包含符号链接');
      if (stats.isDirectory()) walk(target, name);
      else if (stats.isFile()) files.push({name, size: stats.size});
      else fail('集合内包含不支持的文件类型');
    }
  };
  walk(directory.path);
  return files;
}
function collectionMember(service, projectId, asset, name) {
  if (!asset.collection) fail('此素材不是文件集合');
  const directory = validatePath(service, projectId, asset.relativePath, true);
  const target = path.resolve(directory.path, memberName(name));
  if (!inside(directory.path, target)) fail('集合文件路径超出素材目录');
  const result = validatePath(service, projectId, path.relative(service.projectDir(projectId), target), false);
  if (!inside(fs.realpathSync(directory.path), fs.realpathSync(target))) fail('集合文件不在素材目录内');
  return result;
}

async function createArchivePlan(service, projectId, {folderId, versionGroupId, assetId, directory, includeFolders = false} = {}) {
  // Snapshot only registered artifacts. In-progress working files and settings
  // never enter the plan, even when an existing workflow is still running.
  const raw = JSON.parse(JSON.stringify(service.get(projectId)));
  const [{serializeArtifactProject}, {buildFileFolders}, {catalog}] = await Promise.all([
    import('../../shared/artifact-names.mjs'), import('../../shared/file-organization.mjs'), Promise.resolve(require('./graph'))
  ]);
  const project = serializeArtifactProject(raw, catalog);
  const index = buildFileFolders(project, catalog);
  if (directory !== undefined && (directory !== 'process' || !folderId || assetId)) fail('文件目录范围无效');
  if (versionGroupId !== undefined && folderId === undefined) fail('请先选择版本所属素材文件夹');
  for (const value of [folderId, versionGroupId, assetId]) if (value !== undefined && (typeof value !== 'string' || !value || value.length > 10000)) fail('打包范围参数无效');
  if (assetId !== undefined && (folderId !== undefined || versionGroupId !== undefined)) fail('不能同时指定文件和文件夹范围');
  const folders = folderId === undefined ? index.folders : index.folders.filter(folder => folder.id === folderId);
  if (!folders.length && folderId !== undefined) fail('素材文件夹不存在', 404);
  const selectedGroup = versionGroupId === undefined ? null : folders[0].versionGroups.find(group => group.id === versionGroupId);
  if (versionGroupId !== undefined && !selectedGroup) fail('版本文件夹不存在', 404);
  const selectedAsset = assetId === undefined ? null : project.assets.find(asset => asset.id === assetId);
  if (assetId !== undefined && !selectedAsset) fail('素材不存在', 404);
  const entries = [], used = new Set();
  const reserve = (parent, value, directory = false) => {
    const name = safeComponent(value, directory ? '未命名文件夹' : '未命名文件');
    const extension = directory ? '' : path.posix.extname(name), stem = extension ? name.slice(0, -extension.length) : name;
    let candidate = parent ? `${parent}/${name}` : name, suffix = 1;
    while (used.has(candidate.toLocaleLowerCase('en-US'))) {
      suffix += 1;
      candidate = `${parent ? `${parent}/` : ''}${stem.slice(0, 160)} (${suffix})${extension}`;
    }
    used.add(candidate.toLocaleLowerCase('en-US'));
    return candidate;
  };
  const addDirectory = (parent, name) => {
    const result = reserve(parent, name, true);
    entries.push({name: `${result}/`, directory: true});
    return result;
  };
  const addAsset = (asset, parent) => {
    if (asset.url) {
      let url;
      try {url = new URL(asset.url);} catch (_) {fail('网页链接记录无效');}
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('网页链接记录无效');
      entries.push({name: reserve(parent, /\.url$/i.test(asset.name) ? asset.name : `${asset.name}.url`), content: Buffer.from(`[InternetShortcut]\r\nURL=${url.href}\r\n`)});
      return;
    }
    const file = validatePath(service, projectId, asset.relativePath, asset.collection);
    if (!asset.collection) {entries.push({name: reserve(parent, asset.name), ...file}); return;}
    const collectionRoot = addDirectory(parent, asset.name);
    const walk = (directory, prefix) => {
      for (const entry of fs.readdirSync(directory, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
        const target = path.join(directory, entry.name), stats = fs.lstatSync(target);
        if (stats.isSymbolicLink()) fail('集合内不能包含符号链接');
        if (stats.isDirectory()) walk(target, addDirectory(prefix, entry.name));
        else if (stats.isFile()) entries.push({name: reserve(prefix, entry.name), ...validatePath(service, projectId, path.relative(service.projectDir(projectId), target), false)});
        else fail('集合内包含不支持的文件类型');
      }
    };
    walk(file.path, collectionRoot);
  };
  const top = addDirectory('', project.name || 'LiveFlow');
  let assetParent;
  if (selectedAsset) {
    const folder = includeFolders && folders.find(f => f.assets.some(a => a.id === assetId));
    assetParent = [folder && safeComponent(folder.name),
      includeFolders && index.assetDirectory(selectedAsset) === 'process' && '过程文件'].filter(Boolean).join('/');
    addAsset(selectedAsset, top);
  }
  else for (const folder of folders) {
    const folderPath = addDirectory(top, folder.name), groupPaths = new Map();
    let processPath = !selectedGroup ? addDirectory(folderPath, '过程文件') : null;
    const assets = selectedGroup ? selectedGroup.assets.filter(asset => !directory || index.assetDirectory(asset) === directory)
      : directory ? folder.processDirectory.assets : folder.assets;
    for (const asset of assets) {
      const groupId = folder.versionGroupByAsset.get(asset.id);
      let parent = folderPath;
      if (index.assetDirectory(asset) === 'process') {
        processPath ||= addDirectory(folderPath, '过程文件');
        parent = processPath;
      }
      if (groupId) {
        const groupKey = `${parent}:${groupId}`;
        if (!groupPaths.has(groupKey)) groupPaths.set(groupKey, addDirectory(parent, folder.versionGroups.find(group => group.id === groupId).name));
        parent = groupPaths.get(groupKey);
      }
      addAsset(asset, parent);
    }
  }
  const label = selectedAsset?.name || (selectedGroup ? `${folders[0].name}_${selectedGroup.name}_版本` : folderId ? folders[0].name : project.name);
  return {name: `${safeComponent(label || 'LiveFlow')}.zip`, entries, projectId,
    ...(includeFolders ? {assetParent} : {}),
    fileCount: entries.filter(entry => !entry.directory).length,
    totalBytes: entries.reduce((sum, entry) => sum + (entry.stats?.size || entry.content?.length || 0), 0)};
}

/** Open only when archiver consumes a file, keeping memory and handles bounded. */
function artifactReadStream(entry) {
  let source, started = false;
  return new Readable({
    read() {
      if (started) {source?.resume(); return;}
      started = true;
      try {
        noSymlinks(entry.path);
        const descriptor = fs.openSync(entry.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        const stats = fs.fstatSync(descriptor);
        if (!stats.isFile() || stats.size !== entry.stats.size || stats.ino !== entry.stats.ino || stats.mtimeMs !== entry.stats.mtimeMs) {
          fs.closeSync(descriptor); fail('打包期间文件发生变化，请重新下载', 409);
        }
        source = fs.createReadStream(entry.path, {fd: descriptor, autoClose: true});
        source.on('data', chunk => {if (!this.push(chunk)) source.pause();});
        source.once('end', () => this.push(null));
        source.once('error', error => this.destroy(error));
      } catch (error) {this.destroy(error);}
    },
    destroy(error, callback) {source?.destroy(); callback(error);}
  });
}
function streamArchive(plan, req, res, next, {archiveFactory = archiver} = {}) {
  if (req.aborted || res.destroyed) return null;
  const setHeaders = () => {
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="LiveFlow.zip"; filename*=UTF-8''${encodeURIComponent(plan.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
  };
  // Express also routes HEAD to GET handlers. Validate the plan, but never
  // read/compress gigabytes merely to answer a metadata request.
  if (req.method === 'HEAD') {setHeaders(); res.end(); return null;}
  const archive = archiveFactory('zip', {forceZip64: true, zlib: {level: 6}});
  const streams = new Set();
  let stopped = false;
  const stop = error => {
    if (stopped) return;
    stopped = true;
    for (const stream of streams) stream.destroy();
    archive.abort();
    if (error) {
      if (res.headersSent) res.destroy(error);
      else {res.removeHeader('Content-Type'); res.removeHeader('Content-Disposition'); next(error);}
    }
  };
  res.once('close', () => {if (!res.writableFinished) stop();});
  req.once('aborted', () => stop());
  archive.on('error', stop);
  archive.on('warning', stop); // A missing file must not silently produce a partial-success ZIP.
  setHeaders();
  archive.pipe(res);
  for (const entry of plan.entries) {
    if (entry.directory) archive.append('', {name: entry.name, type: 'directory'});
    else if (entry.content) archive.append(entry.content, {name: entry.name});
    else {
      const stream = artifactReadStream(entry);
      streams.add(stream); stream.once('close', () => streams.delete(stream));
      stream.once('error', stop);
      archive.append(stream, {name: entry.name, date: entry.stats.mtime,
        store: /\.(?:mp4|mkv|mov|avi|webm|mp3|m4a|aac|flac|wav|ogg|png|jpe?g|webp|gif|zip|gz|pdf)$/i.test(entry.name)});
    }
  }
  archive.finalize().catch(stop);
  return archive;
}

module.exports = {createArchivePlan, streamArchive, collectionFiles, collectionMember, safeComponent};
