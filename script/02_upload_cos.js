/**
 * 上传文件到腾讯云 COS
 */

const path = require('path');
const fs = require('fs');
const COS = require('cos-nodejs-sdk-v5');
const config = require('../config');
const logger = require('../utils/logger');
const {requireCosConfiguration} = require('../utils/cosConfiguration');

const COS_ROOT_PREFIX = 'liveworkflow/upload';

let cosClient = null;
let clientCredentials = null;

const getCosClient = () => {
  const secretId = String(config.tencent.secretId || '').trim();
  const secretKey = String(config.tencent.secretKey || '').trim();
  if (!cosClient || clientCredentials?.secretId !== secretId || clientCredentials?.secretKey !== secretKey) {
    cosClient = new COS({
      SecretId: secretId,
      SecretKey: secretKey
    });
    clientCredentials = {secretId, secretKey};
  }

  return cosClient;
};

const buildCosObjectKey = (timestamp, fileName) => {
  return path.posix.join(COS_ROOT_PREFIX, timestamp, fileName);
};

const getSignedCosUrl = (bucket, region, key) => {
  const cos = getCosClient();

  return new Promise((resolve, reject) => {
    cos.getObjectUrl({
      Bucket: bucket,
      Region: region,
      Key: key,
      Sign: true,
      Expires: 2 * 60 * 60
    }, (err, data) => {
      if (err) return reject(err);
      return resolve(data.Url);
    });
  });
};

/**
 * 上传文件到 COS
 * @param {string} filePath
 * @param {string} cosPath
 * @param {string|null} taskId
 * @param {function|null} onProgress
 * @returns {Promise<string>}
 */
const uploadToCos = (filePath, cosPath, taskId = null, onProgress = null) => {
  return new Promise((resolve, reject) => {
    const {bucket, region} = requireCosConfiguration();
    const cos = getCosClient();

    logger.step('上传COS', 'start', taskId);
    logger.info(`上传文件: ${filePath}`, taskId);
    logger.info(`COS路径: ${cosPath}`, taskId);

    cos.putObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath,
      Body: fs.createReadStream(filePath),
      ContentLength: fs.statSync(filePath).size
    }, async (err) => {
      if (err) {
        logger.step('上传COS', 'fail', taskId);
        logger.error(`上传失败: ${err.message}`, taskId);
        reject(err);
        return;
      }

      try {
        const url = await getSignedCosUrl(bucket, region, cosPath);
        logger.step('上传COS', 'complete', taskId);
        logger.success(`上传完成: ${url}`, taskId);
        resolve(url);
      } catch (signErr) {
        logger.step('上传COS', 'fail', taskId);
        logger.error(`生成 COS 访问地址失败: ${signErr.message}`, taskId);
        reject(signErr);
      }
    });

    if (onProgress && typeof onProgress === 'function') {
      cos.on('progress', onProgress);
    }
  });
};

const uploadAudio = (audioPath, timestamp, taskId = null, rootPrefix = COS_ROOT_PREFIX, displayName) => {
  const fileName = displayName ? require('../app/canvas/archive-service').safeComponent(displayName) : path.basename(audioPath);
  const cosPath = path.posix.join(require('../utils/cosPath').normalizeCosPrefix(rootPrefix), timestamp, fileName);
  return uploadToCos(audioPath, cosPath, taskId);
};

const uploadGeneratedFile = (filePath, timestamp, taskId = null) => {
  const fileName = path.basename(filePath);
  const cosPath = buildCosObjectKey(timestamp, fileName);
  return uploadToCos(filePath, cosPath, taskId);
};

const downloadFromCos = (cosPath, localPath, taskId = null) => {
  return new Promise((resolve, reject) => {
    const {bucket, region} = requireCosConfiguration();
    const cos = getCosClient();

    logger.step('下载COS', 'start', taskId);
    logger.info(`下载文件: ${cosPath}`, taskId);
    logger.info(`本地路径: ${localPath}`, taskId);

    cos.getObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath,
      Output: localPath
    }, (err) => {
      if (err) {
        logger.step('下载COS', 'fail', taskId);
        logger.error(`下载失败: ${err.message}`, taskId);
        reject(err);
        return;
      }

      logger.step('下载COS', 'complete', taskId);
      logger.success(`下载完成: ${localPath}`, taskId);
      resolve(localPath);
    });
  });
};

const listCosFiles = async (prefix = COS_ROOT_PREFIX) => {
  const {bucket, region} = requireCosConfiguration();
  const cos = getCosClient();

  return new Promise((resolve, reject) => {
    cos.getBucket({
      Bucket: bucket,
      Region: region,
      Prefix: prefix
    }, (err, data) => {
      if (err) return reject(err);
      return resolve(data.Contents || []);
    });
  });
};

const deleteFromCos = (cosPath, taskId = null) => {
  return new Promise((resolve, reject) => {
    const {bucket, region} = requireCosConfiguration();
    const cos = getCosClient();

    cos.deleteObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath
    }, (err) => {
      if (err) {
        logger.error(`删除失败: ${err.message}`, taskId);
        reject(err);
        return;
      }

      logger.info(`已删除: ${cosPath}`, taskId);
      resolve(true);
    });
  });
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 02_upload_cos.js <文件路径> [COS路径]');
    process.exit(1);
  }

  runCli(async () => {
    const filePath = args[0];
    const cosPath = args[1] || buildCosObjectKey('manual', path.basename(filePath));
    const url = await uploadToCos(filePath, cosPath);
    console.log(`文件URL: ${url}`);
  });
}

module.exports = {
  COS_ROOT_PREFIX,
  uploadToCos,
  uploadAudio,
  uploadGeneratedFile,
  downloadFromCos,
  listCosFiles,
  deleteFromCos,
  getCosClient,
  buildCosObjectKey,
  getSignedCosUrl
};
