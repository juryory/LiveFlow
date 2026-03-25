/**
 * 上传文件到腾讯云COS
 */

const path = require('path');
const fs = require('fs');
const COS = require('cos-nodejs-sdk-v5');
const config = require('../config');
const logger = require('../utils/logger');
const { getBaseName } = require('../utils/helpers');

// 初始化COS客户端
let cosClient = null;

const getCosClient = () => {
  if (!cosClient) {
    cosClient = new COS({
      SecretId: config.tencent.secretId,
      SecretKey: config.tencent.secretKey
    });
  }
  return cosClient;
};

/**
 * 上传文件到COS
 * @param {string} filePath - 本地文件路径
 * @param {string} cosPath - COS存储路径
 * @param {string} taskId - 任务ID
 * @param {function} onProgress - 进度回调
 * @returns {Promise<string>} COS URL
 */
const uploadToCos = (filePath, cosPath, taskId = null, onProgress = null) => {
  return new Promise((resolve, reject) => {
    const cos = getCosClient();
    const bucket = config.cos.bucket;
    const region = config.cos.region;

    logger.step('上传COS', 'start', taskId);
    logger.info(`上传文件: ${filePath}`, taskId);
    logger.info(`COS路径: ${cosPath}`, taskId);

    cos.putObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath,
      Body: fs.createReadStream(filePath),
      ContentLength: fs.statSync(filePath).size
    }, (err, data) => {
      if (err) {
        logger.step('上传COS', 'fail', taskId);
        logger.error(`上传失败: ${err.message}`, taskId);
        reject(err);
      } else {
        const url = `https://${bucket}.cos.${region}.myqcloud.com/${cosPath}`;
        logger.step('上传COS', 'complete', taskId);
        logger.success(`上传完成: ${url}`, taskId);
        resolve(url);
      }
    });

    // 进度回调
    if (onProgress && typeof onProgress === 'on') {
      cos.on('progress', onProgress);
    }
  });
};

/**
 * 上传音频文件（自动生成路径）
 * @param {string} audioPath - 音频文件路径
 * @param {string} timestamp - 时间戳目录名
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} COS URL
 */
const uploadAudio = (audioPath, timestamp, taskId = null) => {
  const fileName = path.basename(audioPath);
  const cosPath = `${timestamp}/${fileName}`;
  return uploadToCos(audioPath, cosPath, taskId);
};

/**
 * 下载文件从COS
 * @param {string} cosPath - COS存储路径
 * @param {string} localPath - 本地保存路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 本地文件路径
 */
const downloadFromCos = (cosPath, localPath, taskId = null) => {
  return new Promise((resolve, reject) => {
    const cos = getCosClient();
    const bucket = config.cos.bucket;
    const region = config.cos.region;

    logger.step('下载COS', 'start', taskId);
    logger.info(`下载文件: ${cosPath}`, taskId);
    logger.info(`本地路径: ${localPath}`, taskId);

    cos.getObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath,
      Output: localPath
    }, (err, data) => {
      if (err) {
        logger.step('下载COS', 'fail', taskId);
        logger.error(`下载失败: ${err.message}`, taskId);
        reject(err);
      } else {
        logger.step('下载COS', 'complete', taskId);
        logger.success(`下载完成: ${localPath}`, taskId);
        resolve(localPath);
      }
    });
  });
};

/**
 * 列出COS目录下的文件
 * @param {string} prefix - 目录前缀
 * @param {string} taskId - 任务ID
 * @returns {Promise<Array>} 文件列表
 */
const listCosFiles = async (prefix = '', taskId = null) => {
  const cos = getCosClient();
  const bucket = config.cos.bucket;
  const region = config.cos.region;

  return new Promise((resolve, reject) => {
    cos.getBucket({
      Bucket: bucket,
      Region: region,
      Prefix: prefix
    }, (err, data) => {
      if (err) {
        reject(err);
      } else {
        resolve(data.Contents || []);
      }
    });
  });
};

/**
 * 删除COS文件
 * @param {string} cosPath - COS存储路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<boolean>}
 */
const deleteFromCos = (cosPath, taskId = null) => {
  return new Promise((resolve, reject) => {
    const cos = getCosClient();
    const bucket = config.cos.bucket;
    const region = config.cos.region;

    cos.deleteObject({
      Bucket: bucket,
      Region: region,
      Key: cosPath
    }, (err, data) => {
      if (err) {
        logger.error(`删除失败: ${err.message}`, taskId);
        reject(err);
      } else {
        logger.info(`已删除: ${cosPath}`, taskId);
        resolve(true);
      }
    });
  });
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 02_upload_cos.js <文件路径> [COS路径]');
    process.exit(1);
  }

  const filePath = args[0];
  const cosPath = args[1] || path.basename(filePath);

  uploadToCos(filePath, cosPath)
    .then(url => {
      console.log(`文件URL: ${url}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  uploadToCos,
  uploadAudio,
  downloadFromCos,
  listCosFiles,
  deleteFromCos,
  getCosClient
};