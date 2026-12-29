const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const {fail, normalizeGraph} = require('./graph');

function inside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

// Check every component without following directory junctions or symlinks.
function safePath(root, target, {missing = false} = {}) {
  root = path.resolve(root); target = path.resolve(target);
  if (!inside(root, target)) fail('项目文件路径不在指定目录内');
  const parts = path.relative(root, target).split(path.sep);
  let current = root;
  for (const part of ['', ...parts]) {
    if (part) current = path.join(current, part);
    let stats;
    try { stats = fs.lstatSync(current); }
    catch (error) { if (missing && error.code === 'ENOENT') return target; throw error; }
    if (stats.isSymbolicLink()) fail('项目路径不能包含符号链接');
  }
  const realRoot = fs.realpathSync(root), realTarget = fs.realpathSync(target);
  if (!inside(realRoot, realTarget)) fail('项目文件路径不在指定目录内');
  return target;
}

function tree(root, target) {
  safePath(root, target);
  const files = [], directories = [];
  const walk = file => {
    safePath(root, file);
    const stats = fs.lstatSync(file);
    if (stats.isFile()) files.push(file);
    else if (stats.isDirectory()) {
      directories.push(file);
      for (const name of fs.readdirSync(file)) walk(path.join(file, name));
    } else fail('项目中包含不支持的文件类型');
  };
  walk(target);
  return {files, directories};
}

function assertRevision(service, id, revision) {
  const project = service.idle(id);
  if (project.run?.status === 'running') fail('工作流正在运行，请结束后再复制或删除', 409);
  if (revision !== project.revision) fail('工作流已更新，请刷新后重试', 409);
  return project;
}

function removeOwnTree(root, target) {
  try { fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  // Re-check the absolute target and its contents immediately before recursion.
  tree(root, target);
  fs.rmSync(target, {recursive: true, force: true});
}

function duplicateProject(service, id, {name, revision} = {}, launchSnapshot = null) {
  const source = assertRevision(service, id, revision);
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) fail('请输入有效的工作流名称');
  const referenced = new Set(source.graph.nodes.filter(node => node.kind === 'media').map(node => node.data.assetId));
  for (const node of source.graph.nodes) for (const assetId of node.data.attachmentAssetIds || []) referenced.add(assetId);
  const produced = new Set(Object.values(source.runtime || {}).flatMap(runtime => (runtime.outputs || []).map(asset => asset.id)));
  const originals = asset => !asset.runId && !asset.producerNodeId && !asset.sourceNodeId && !asset.sourceRunId
    && !asset.producerNode?.id && !produced.has(asset.id)
    && (['import', 'link'].includes(asset.origin) || (!asset.origin && asset.lineageVersion == null));
  const selected = source.assets.filter(asset => referenced.has(asset.id) || (!launchSnapshot && originals(asset)));
  const assetMap = new Map();
  const createdAt = new Date().toISOString();
  const next = {id: randomUUID(), name: String(name?.trim() || `${source.name} · 副本`).slice(0, 150), revision: 0,
    createdAt, assets: [], graph: {nodes: [], edges: []}, runtime: {}, run: null};
  if (source.template) next.template = JSON.parse(JSON.stringify(source.template));
  if (launchSnapshot) {
    next.snapshot = {sourceId: source.snapshot?.sourceId || id, sourceName: source.snapshot?.sourceName || source.name,
      revision, createdAt, input: selected.find(asset => ['video','audio'].includes(asset.type))?.name || selected[0]?.name};
    next.name = [next.snapshot.sourceName.slice(0,65), next.snapshot.input?.slice(0,70), next.id.slice(0,6)].filter(Boolean).join(' · ');
  }
  const sourceRoot = service.projectDir(id), plans = [];
  for (const asset of selected) {
    const copy = {id: randomUUID(), name: asset.name, type: asset.type, format: asset.format,
      collection: Boolean(asset.collection), size: asset.size, createdAt};
    assetMap.set(asset.id, copy.id);
    if (asset.url) {
      let url;
      try { url = new URL(asset.url); } catch (_) { fail('来源网页链接无效'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('来源网页链接无效');
      copy.url = url.href;
    } else {
      if (typeof copy.format !== 'string' || !/^[a-z0-9]{1,12}$/i.test(copy.format)) fail('来源素材格式无效');
      const file = safePath(sourceRoot, service.resolvePath(id, asset.relativePath));
      const stats = fs.lstatSync(file);
      if (copy.collection ? !stats.isDirectory() : !stats.isFile()) fail('来源素材文件类型与记录不一致');
      copy.relativePath = path.join('assets', copy.collection ? copy.id : `${copy.id}.${copy.format}`);
      const inspected = tree(sourceRoot, file);
      plans.push({file, copy, inspected});
    }
    next.assets.push(copy);
  }
  const graph = JSON.parse(JSON.stringify(source.graph));
  for (const node of graph.nodes) if (node.kind === 'media') node.data.assetId = assetMap.get(node.data.assetId);
  for (const node of graph.nodes) if (node.data.attachmentAssetIds)
    node.data.attachmentAssetIds = node.data.attachmentAssetIds.map(assetId => assetMap.get(assetId));
  next.graph = normalizeGraph(graph, next.assets);
  const destination = service.projectDir(next.id), metadata = service.store.file(next.id);
  let directoryCreated = false, metadataAttempted = false;
  try {
    safePath(service.store.root, metadata, {missing: true});
    if (fs.existsSync(metadata)) fail('新工作流标识已存在，请重试', 409);
    if (plans.length) {
      fs.mkdirSync(service.uploadDir, {recursive: true});
      safePath(service.uploadDir, destination, {missing: true});
      fs.mkdirSync(destination); directoryCreated = true;
      for (const {file, copy, inspected} of plans) {
        const target = service.resolvePath(next.id, copy.relativePath);
        safePath(destination, target, {missing: true});
        fs.mkdirSync(copy.collection ? target : path.dirname(target), {recursive: true});
        for (const directory of inspected.directories) fs.mkdirSync(path.join(target, path.relative(file, directory)), {recursive: true});
        for (const input of inspected.files) {
          const output = copy.collection ? path.join(target, path.relative(file, input)) : target;
          safePath(sourceRoot, input); safePath(destination, output, {missing: true});
          try { fs.linkSync(input, output); }
          catch (error) { fail('无法复用工作流素材（硬链接失败），请确认素材可读取且位于同一磁盘', ['ENOSPC', 'EDQUOT'].includes(error.code) ? 507 : 409); }
        }
      }
    }
    metadataAttempted = true;
    return launchSnapshot ? launchSnapshot(next) : service.store.save(next);
  } catch (error) {
    if (metadataAttempted) for (const file of [metadata, `${metadata}.tmp`]) {
      try { safePath(service.store.root, file, {missing: true}); fs.unlinkSync(file); }
      catch (cleanupError) { if (cleanupError.code !== 'ENOENT') error.message += '；新工作流记录未能清理'; }
    }
    if (directoryCreated) {
      try { removeOwnTree(service.uploadDir, destination); }
      catch (_) { error.message += '；新工作流临时文件未能清理'; }
    }
    throw error;
  }
}

function deleteProject(service, id, {revision} = {}) {
  assertRevision(service, id, revision);
  const metadata = safePath(service.store.root, service.store.file(id));
  const directory = service.projectDir(id);
  let hasFiles = true;
  try { fs.lstatSync(directory); } catch (error) { if (error.code === 'ENOENT') hasFiles = false; else throw error; }
  if (hasFiles) tree(service.uploadDir, directory);
  const token = randomUUID();
  const stagedMetadata = path.join(service.store.root, '.deleted-projects', `${token}.json`);
  const stagedDirectory = path.join(service.uploadDir, '.deleted-projects', token);
  safePath(service.store.root, stagedMetadata, {missing: true});
  fs.mkdirSync(path.dirname(stagedMetadata), {recursive: true});
  safePath(service.store.root, stagedMetadata, {missing: true});
  if (hasFiles) {
    safePath(service.uploadDir, stagedDirectory, {missing: true});
    fs.mkdirSync(path.dirname(stagedDirectory), {recursive: true});
    safePath(service.uploadDir, stagedDirectory, {missing: true});
  }
  let filesStaged = false;
  try {
    if (hasFiles) {
      // Both absolute paths and every child were checked against uploadDir.
      safePath(service.uploadDir, directory); safePath(service.uploadDir, stagedDirectory, {missing: true});
      fs.renameSync(directory, stagedDirectory); filesStaged = true;
    }
    safePath(service.store.root, metadata); safePath(service.store.root, stagedMetadata, {missing: true});
    fs.renameSync(metadata, stagedMetadata);
  } catch (error) {
    if (filesStaged) {
      try {
        safePath(service.uploadDir, stagedDirectory); safePath(service.uploadDir, directory, {missing: true});
        fs.renameSync(stagedDirectory, directory);
      } catch (_) { error.message += '；工作流文件回滚失败，请保留暂存目录'; }
    }
    throw error;
  }
  const result = {deletedId: id};
  try {
    if (filesStaged) removeOwnTree(service.uploadDir, stagedDirectory);
    safePath(service.store.root, stagedMetadata); fs.unlinkSync(stagedMetadata);
  } catch (_) { result.warning = '工作流已删除，部分磁盘文件暂未清理，请检查服务器文件权限'; }
  return result;
}

module.exports = {duplicateProject, deleteProject};
