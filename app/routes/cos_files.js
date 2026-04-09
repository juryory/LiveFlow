/**
 * COS file browser routes.
 */
const express = require('express');
const archiver = require('archiver');
const https = require('https');
const http = require('http');
const config = require('../../config');
const logger = require('../../utils/logger');
const {
  listCosFiles,
  getSignedCosUrl,
  deleteFromCos
} = require('../../script/02_upload_cos');
const { sendError } = require('../../utils/httpErrors');

const router = express.Router();
const COS_ROOT_PREFIX = 'liveworkflow/upload';

router.get('/cos-files', async (req, res) => {
  try {
    const files = await listCosFiles(`${COS_ROOT_PREFIX}/`);
    // Group by timestamp folder
    const folders = {};
    for (const file of files) {
      const key = file.Key;
      const relative = key.replace(`${COS_ROOT_PREFIX}/`, '');
      const parts = relative.split('/');
      if (parts.length < 2 || !parts[0]) continue;
      const folder = parts[0];
      const filename = parts.slice(1).join('/');
      if (!filename) continue;
      if (!folders[folder]) folders[folder] = [];
      folders[folder].push({
        key,
        name: filename,
        size: parseInt(file.Size, 10) || 0,
        modified: file.LastModified
      });
    }

    const result = Object.entries(folders)
      .map(([name, folderFiles]) => ({ name, files: folderFiles }))
      .sort((a, b) => b.name.localeCompare(a.name));

    res.json({ success: true, folders: result });
  } catch (err) {
    sendError(res, err, { context: '获取COS文件列表失败' });
  }
});

const SAFE_FOLDER_NAME = /^[A-Za-z0-9._-]+$/;
const FORBIDDEN_SEGMENT_CHARS = /[\\\0\r\n]/;

function buildSafeCosKey(folder, filename) {
  if (!folder || !filename) {
    throw Object.assign(new Error('参数不完整'), { status: 400 });
  }
  if (!SAFE_FOLDER_NAME.test(folder)) {
    throw Object.assign(new Error('非法的文件夹名'), { status: 400 });
  }
  const segments = String(filename).split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw Object.assign(new Error('非法的文件名'), { status: 400 });
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) {
      throw Object.assign(new Error('非法的文件名'), { status: 400 });
    }
  }
  return `${COS_ROOT_PREFIX}/${folder}/${segments.join('/')}`;
}

router.get('/cos-files/:folder/:filename(*)', async (req, res) => {
  try {
    const key = buildSafeCosKey(req.params.folder, req.params.filename);
    const bucket = config.cos.bucket;
    const region = config.cos.region;
    const url = await getSignedCosUrl(bucket, region, key);

    const ext = req.params.filename.split('.').pop().toLowerCase();
    const textExts = ['txt', 'md', 'json', 'srt', 'html'];

    if (textExts.includes(ext)) {
      // Fetch content and return as text
      const https = require('https');
      const http = require('http');
      const parsedUrl = new URL(url);
      const client = parsedUrl.protocol === 'https:' ? https : http;

      let responded = false;
      const respondError = (fetchErr) => {
        if (responded) return;
        responded = true;
        sendError(res, fetchErr, { context: '获取COS文件内容失败' });
      };

      const request = client.get(url, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          if (responded) return;
          responded = true;
          const content = Buffer.concat(chunks).toString('utf8');
          res.json({ success: true, content, name: req.params.filename, ext });
        });
        response.on('error', respondError);
      });
      request.on('error', respondError);
      request.setTimeout(30000, () => {
        request.destroy();
        if (!responded) {
          responded = true;
          res.status(504).json({ error: '请求超时' });
        }
      });
    } else {
      res.json({ success: true, downloadUrl: url, name: req.params.filename, ext });
    }
  } catch (err) {
    sendError(res, err, { context: '获取COS文件内容失败' });
  }
});

async function listFolderObjects(folder) {
  if (!SAFE_FOLDER_NAME.test(folder)) {
    throw Object.assign(new Error('非法的文件夹名'), { status: 400 });
  }
  const prefix = `${COS_ROOT_PREFIX}/${folder}/`;
  const objects = await listCosFiles(prefix);
  return objects.filter((obj) => obj && obj.Key && obj.Key !== prefix);
}

function fetchAsStream(url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const request = client.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 400) {
        response.resume();
        reject(new Error(`远程响应 ${response.statusCode}`));
        return;
      }
      resolve(response);
    });
    request.on('error', reject);
    request.setTimeout(60000, () => {
      request.destroy(new Error('远程下载超时'));
    });
  });
}

router.delete('/cos-files/:folder', async (req, res) => {
  try {
    if (!SAFE_FOLDER_NAME.test(req.params.folder)) {
      return res.status(400).json({ success: false, error: '非法的文件夹名' });
    }
    const objects = await listFolderObjects(req.params.folder);
    if (objects.length === 0) {
      return res.status(404).json({ success: false, error: '文件夹不存在或已为空' });
    }

    let deleted = 0;
    const failures = [];
    for (const obj of objects) {
      try {
        await deleteFromCos(obj.Key);
        deleted += 1;
      } catch (err) {
        failures.push({ key: obj.Key, error: err.message });
        logger.error(`删除 COS 对象失败 ${obj.Key}: ${err.message}`);
      }
    }

    logger.info(`已删除 COS 文件夹: ${req.params.folder} (${deleted}/${objects.length})`);
    return res.json({
      success: failures.length === 0,
      message: failures.length === 0
        ? `已删除 ${deleted} 个文件`
        : `部分删除失败 (${deleted}/${objects.length})`,
      deleted,
      failed: failures.length,
      failures
    });
  } catch (err) {
    sendError(res, err, { context: '删除COS文件夹失败' });
  }
});

router.delete('/cos-files/:folder/:filename(*)', async (req, res) => {
  try {
    const key = buildSafeCosKey(req.params.folder, req.params.filename);
    await deleteFromCos(key);
    logger.info(`已删除 COS 文件: ${key}`);
    return res.json({ success: true, message: '文件已删除' });
  } catch (err) {
    sendError(res, err, { context: '删除COS文件失败' });
  }
});

router.get('/cos-archive/:folder', async (req, res) => {
  try {
    const folder = req.params.folder;
    if (!SAFE_FOLDER_NAME.test(folder)) {
      return res.status(400).json({ success: false, error: '非法的文件夹名' });
    }

    const objects = await listFolderObjects(folder);
    if (objects.length === 0) {
      return res.status(404).json({ success: false, error: '文件夹为空' });
    }

    const archiveName = `${folder}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(archiveName)}"; filename*=UTF-8''${encodeURIComponent(archiveName)}`
    );

    const archive = archiver('zip', { zlib: { level: 6 } });
    let archiveError = null;
    archive.on('warning', (err) => logger.warn(`zip 警告: ${err.message}`));
    archive.on('error', (err) => {
      archiveError = err;
      logger.error(`zip 打包失败: ${err.message}`);
      try { res.destroy(err); } catch (_) { /* ignore */ }
    });
    archive.pipe(res);

    const bucket = config.cos.bucket;
    const region = config.cos.region;
    const prefix = `${COS_ROOT_PREFIX}/${folder}/`;

    for (const obj of objects) {
      if (archiveError) break;
      const relativeName = obj.Key.startsWith(prefix) ? obj.Key.slice(prefix.length) : obj.Key;
      if (!relativeName) continue;
      try {
        const signedUrl = await getSignedCosUrl(bucket, region, obj.Key);
        const stream = await fetchAsStream(signedUrl);
        archive.append(stream, { name: relativeName });
        // Wait until this entry is fully consumed before moving to the next
        // to avoid keeping many open sockets at once.
        await new Promise((resolve, reject) => {
          stream.on('end', resolve);
          stream.on('error', reject);
        });
      } catch (entryErr) {
        logger.error(`zip 添加条目失败 ${obj.Key}: ${entryErr.message}`);
        archive.append(`下载 ${relativeName} 失败: ${entryErr.message}\n`, { name: `${relativeName}.error.txt` });
      }
    }

    if (!archiveError) {
      await archive.finalize();
    }
  } catch (err) {
    if (!res.headersSent) {
      sendError(res, err, { context: '打包COS文件夹失败' });
    } else {
      logger.error(`打包COS文件夹失败: ${err.message}`);
      try { res.end(); } catch (_) { /* ignore */ }
    }
  }
});

module.exports = router;
