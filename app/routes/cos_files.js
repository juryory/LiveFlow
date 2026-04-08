/**
 * COS file browser routes.
 */
const express = require('express');
const config = require('../../config');
const logger = require('../../utils/logger');
const { listCosFiles, getSignedCosUrl } = require('../../script/02_upload_cos');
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

module.exports = router;
