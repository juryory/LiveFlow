const path = require('path');
const {randomUUID} = require('crypto');
const COS = require('cos-nodejs-sdk-v5');
const {settingsStore} = require('../../config/settingsStore');
const {requireCosConfiguration} = require('../../utils/cosConfiguration');
const {normalizeCosPrefix, DEFAULT_COS_PREFIX} = require('../../utils/cosPath');
const {createArchivePlan, safeComponent} = require('./archive-service');
const {fail} = require('./graph');

const DEFAULT_SHARE_EXPIRES = 7 * 24 * 60 * 60;
const MAX_SHARE_EXPIRES = 30 * 24 * 60 * 60;
// 公网签名链接有效期：设置项 COS_SHARE_EXPIRES_SEC / 环境变量，默认 7 天，范围 60 秒 ~ 30 天。
function resolveShareExpires() {
  const raw = Number(settingsStore.get('COS_SHARE_EXPIRES_SEC', process.env.COS_SHARE_EXPIRES_SEC));
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SHARE_EXPIRES;
  return Math.min(Math.max(Math.floor(raw), 60), MAX_SHARE_EXPIRES);
}

function createCosStorage({client, configuration, prefix} = {}) {
  const config = configuration || requireCosConfiguration();
  const root = normalizeCosPrefix(prefix ?? settingsStore.get('COS_OUTPUT_PREFIX', DEFAULT_COS_PREFIX));
  const cos = client || new COS({SecretId: config.secretId, SecretKey: config.secretKey});
  const base = {Bucket: config.bucket, Region: config.region};
  const call = (method, args) => new Promise((resolve, reject) => cos[method]({...base, ...args}, (error, data) => error ? reject(error) : resolve(data)));
  const key = value => {
    if (typeof value !== 'string' || !value.startsWith(`${root}/`) || Buffer.byteLength(value) > 1024
      || /[\\\u0000-\u001f\u007f]/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..')) fail('云端路径不在当前 COS 目录内');
    return value;
  };
  return {
    root, bucket: config.bucket, region: config.region,
    shareExpires: resolveShareExpires,
    async exists(target, collection) {
      try {
        if (collection) {
          const page = await call('getBucket', {Prefix: key(target) + '/', MaxKeys: 1});
          return Boolean(page.Contents?.length);
        }
        await call('headObject', {Key: key(target)});
        return true;
      }
      catch (error) {
        if (error.statusCode === 404) return false;
        if (error.statusCode === 403) return true; // Write-only account: use a separate copy.
        throw error;
      }
    },
    upload: (file, target, onProgress) => call('uploadFile', {Key: key(target), FilePath: file, onProgress}),
    async list(prefix = `${root}/`) {
      if (prefix !== `${root}/`) key(prefix.replace(/\/$/, ''));
      const objects = []; let marker = '';
      do {
        const page = await call('getBucket', {Prefix: prefix, Marker: marker, MaxKeys: 1000});
        const files = page.Contents || [];
        for (const file of files) if (file.Key && file.Key !== prefix && file.Key.startsWith(prefix)) {
          objects.push({key: file.Key, name: file.Key.slice(root.length + 1), size: Number(file.Size) || 0, modified: file.LastModified});
        }
        if (page.IsTruncated !== true && page.IsTruncated !== 'true') break;
        const next = page.NextMarker || files.at(-1)?.Key;
        if (!next || next === marker) throw new Error('COS 分页游标无效');
        marker = next;
      } while (true);
      return objects;
    },
    link: (target, download = false) => call('getObjectUrl', {Key: key(target), Sign: true, Expires: resolveShareExpires(),
      ...(download ? {Query: {'response-content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.posix.basename(target))}`}} : {})}).then(data => data.Url),
    async text(target) {
      if (!/\.(txt|md|markdown|srt|json|csv|html|htm)$/i.test(target)) fail('此格式不支持文本预览');
      const result = await call('getObject', {Key: key(target), Range: 'bytes=0-2097151'});
      return Buffer.from(result.Body).subarray(0, 2097152).toString('utf8');
    },
    remove: target => call('deleteObject', {Key: key(target)})
  };
}

// Upload only registered, validated files, including every member of collections.
// Keep the destination snapshot for retries; settings changes cannot redirect a
// partially uploaded artifact to another bucket or silently overwrite a version.
async function uploadAssets(service, project, assetIds, taskId, storage) {
  let storageError;
  if (!storage) try {storage = service.cosFactory();} catch (error) {storageError = error;}
  for (const id of assetIds) {
    const asset = project.assets.find(item => item.id === id);
    if (!asset || asset.url) fail('请选择可上传的本地文件');
    const previous = asset.cos;
    if (previous?.status === 'completed' && previous.relativePath === asset.relativePath) continue;
    asset.cos = {...previous, status: 'uploading', progress: 0, error: null};
    const save = () => {
      for (const runtime of Object.values(project.runtime)) runtime.outputs = (runtime.outputs || []).map(output => output.id === id ? {...asset} : output);
      service.store.save(project);
    };
    save();
    try {
      if (storageError) throw storageError;
      const plan = await createArchivePlan(service, project.id, {assetId: id, includeFolders: true});
      const entries = plan.entries.filter(entry => !entry.directory);
      if (!entries.length || entries.some(entry => !entry.path)) fail('文件集合为空或不能上传');
      const names = entries.map(entry => entry.name.slice(entry.name.indexOf('/') + 1));
      if (previous?.destination && previous.relativePath === asset.relativePath) {
        if (previous.bucket !== storage.bucket || previous.region !== storage.region || previous.root !== storage.root) fail('COS 配置已变更，请恢复原存储桶和目录后重试此文件');
      } else {
        const root = `${storage.root}/${safeComponent(project.name).slice(0, 60)}__${project.id.slice(0, 8)}`;
        const parent = [root, plan.assetParent].filter(Boolean).join('/');
        const reserved = new Set(project.assets.flatMap(a => a.cos?.entries?.map(e => e.key) || []));
        const conflict = names.some(name => reserved.has(parent + '/' + name));
        let destination = parent;
        if (conflict || await storage.exists?.(parent + '/' + names[0].split('/')[0], asset.collection)) {
          destination += '/副本-' + randomUUID().slice(0, 8);
        }
        asset.cos = {status: 'uploading', progress: 0, bucket: storage.bucket, region: storage.region, root: storage.root,
          relativePath: asset.relativePath, destination, completedKeys: []};
      }
      if (!asset.cos.entries) asset.cos.entries = entries.map((entry,i) => ({relativePath: path.relative(service.projectDir(project.id), entry.path),
        key: `${asset.cos.destination}/${names[i]}`}));
      const total = entries.reduce((sum, entry) => sum + entry.stats.size, 0);
      let loaded = 0, lastSave = 0;
      save();
      for (const entry of entries) {
        if (taskId) require('../../utils/cancellation').throwIfCancelled(taskId);
        const target = asset.cos.entries.find(item => item.relativePath === path.relative(service.projectDir(project.id), entry.path))?.key;
        if (!target) fail('本地文件集合已变更，请重新生成后上传');
        if (!asset.cos.completedKeys.includes(target)) {
          await storage.upload(entry.path, target, progress => {
            asset.cos.progress = Math.min(99, Math.round((loaded + Math.min(entry.stats.size, progress.loaded || 0)) / (total || 1) * 100));
            if (Date.now() - lastSave > 1500) {save(); lastSave = Date.now();}
          });
          asset.cos.completedKeys.push(target);
        }
        loaded += entry.stats.size;
        save();
      }
      asset.cos.status = 'completed'; asset.cos.progress = 100; asset.cos.completedAt = new Date().toISOString();
    } catch (error) {
      asset.cos.status = 'failed';
      asset.cos.error = error.status === 400 ? error.message : '上传失败，请检查 COS 配置、权限或网络后重试';
      if (taskId) service.log(project, `COS 上传失败：${asset.name}；本地产物已保留`, asset.producerNodeId);
    }
    save();
  }
  return project;
}

function startUpload(service, id, assetIds) {
  const project = service.idle(id);
  if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > project.assets.length || new Set(assetIds).size !== assetIds.length
    || assetIds.some(id => !project.assets.some(asset => asset.id === id && !asset.url))) fail('请选择有效的本地文件');
  const storage = service.cosFactory(); // Snapshot the destination for this batch.
  project.cloudTransfer = {status: 'uploading', assetIds, startedAt: new Date().toISOString()};
  service.store.save(project);
  service.cloudActive.add(id);
  service.activeCloudProjects.set(id, project);
  const promise = Promise.resolve().then(() => uploadAssets(service, project, assetIds, undefined, storage)).then(() => {
    project.cloudTransfer.status = assetIds.some(id => project.assets.find(asset => asset.id === id)?.cos?.status === 'failed') ? 'failed' : 'completed';
  }).catch(() => {project.cloudTransfer.status = 'failed';}).finally(() => {
    try {service.store.save(project);} finally {service.cloudActive.delete(id); service.activeCloudProjects.delete(id);}
  });
  service.cloudPromises.set(id, promise);
  promise.then(() => service.cloudPromises.delete(id), () => service.cloudPromises.delete(id));
  return project;
}
module.exports = {createCosStorage, uploadAssets, startUpload};
