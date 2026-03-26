/**
 * COS file browser routes.
 */
const express = require('express');
const config = require('../../config');
const logger = require('../../utils/logger');
const { listCosFiles, getSignedCosUrl } = require('../../script/02_upload_cos');

const router = express.Router();
const COS_ROOT_PREFIX = 'liveworkflow/upload';

router.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  return next();
});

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
    logger.error(`获取COS文件列表失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.get('/cos-files/:folder/:filename(*)', async (req, res) => {
  try {
    const key = `${COS_ROOT_PREFIX}/${req.params.folder}/${req.params.filename}`;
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

      const chunks = [];
      const request = client.get(url, (response) => {
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const content = Buffer.concat(chunks).toString('utf8');
          res.json({ success: true, content, name: req.params.filename, ext });
        });
        response.on('error', (fetchErr) => {
          logger.error(`获取COS文件内容失败: ${fetchErr.message}`);
          res.status(500).json({ error: fetchErr.message });
        });
      });
      request.on('error', (fetchErr) => {
        logger.error(`获取COS文件内容失败: ${fetchErr.message}`);
        res.status(500).json({ error: fetchErr.message });
      });
      request.setTimeout(30000, () => {
        request.destroy();
        res.status(504).json({ error: '请求超时' });
      });
    } else {
      res.json({ success: true, downloadUrl: url, name: req.params.filename, ext });
    }
  } catch (err) {
    logger.error(`获取COS文件内容失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
