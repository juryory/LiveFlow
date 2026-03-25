/**
 * ASR语音识别
 * 调用腾讯云ASR服务生成字幕
 */

const fs = require('fs');
const path = require('path');
const tencentcloud = require('tencentcloud-sdk-nodejs');
const config = require('../config');
const logger = require('../utils/logger');
const { sleep, retry } = require('../utils/helpers');

// ASR客户端
const AsrClient = tencentcloud.asr.v20190614.Client;

let asrClient = null;

const getAsrClient = () => {
  if (!asrClient) {
    asrClient = new AsrClient({
      credential: {
        secretId: config.tencent.secretId,
        secretKey: config.tencent.secretKey
      },
      region: config.tencent.region,
      profile: {
        httpProfile: {
          endpoint: 'asr.tencentcloudapi.com'
        }
      }
    });
  }
  return asrClient;
};

/**
 * 提交ASR任务
 * @param {string} audioUrl - 音频URL
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} 任务ID
 */
const submitAsrTask = async (audioUrl, taskId = null) => {
  const client = getAsrClient();

  logger.info(`提交ASR任务: ${audioUrl}`, taskId);

  const params = {
    Url: audioUrl,
    EngineModelType: config.asr.engineModelType,
    ChannelNum: 1,
    ResTextType: 2,  // 返回词级别
    SpeakerDiarization: 1,  // 说话人分离
    SentenceMaxTime: 60  // 单句最大时长
  };

  const response = await client.CreateRecTask(params);
  logger.info(`ASR任务已提交: ${response.Data.TaskId}`, taskId);
  return response.Data.TaskId;
};

/**
 * 查询ASR任务状态
 * @param {number} asrTaskId - ASR任务ID
 * @param {string} taskId - 任务ID
 * @returns {Promise<object>} 任务状态
 */
const queryAsrTask = async (asrTaskId, taskId = null) => {
  const client = getAsrClient();

  const params = {
    TaskId: asrTaskId
  };

  const response = await client.DescribeTaskStatus(params);
  return response.Data;
};

/**
 * 等待ASR任务完成
 * @param {number} asrTaskId - ASR任务ID
 * @param {string} taskId - 任务ID
 * @param {number} intervalMs - 轮询间隔（毫秒）
 * @returns {Promise<object>} 结果
 */
const waitForAsrCompletion = async (asrTaskId, taskId = null, intervalMs = 5000) => {
  logger.step('ASR识别', 'start', taskId);

  while (true) {
    const status = await queryAsrTask(asrTaskId, taskId);

    if (status.Status === 2) {
      // 完成
      logger.step('ASR识别', 'complete', taskId);
      return status;
    } else if (status.Status === 3) {
      // 失败
      logger.step('ASR识别', 'fail', taskId);
      throw new Error(`ASR识别失败: ${status.ErrMsg}`);
    } else {
      // 进行中
      logger.debug(`ASR进度: ${status.StatusStr}`, taskId);
      await sleep(intervalMs);
    }
  }
};

/**
 * 将ASR结果转换为SRT格式
 * @param {object} result - ASR结果
 * @returns {string} SRT格式字幕
 */
const convertToSrt = (result) => {
  const subtitles = [];
  let index = 1;

  // 遍历句子
  if (result.Result && result.Result.SentenceInfo) {
    for (const sentence of result.Result.SentenceInfo) {
      const startTime = msToSrtTime(sentence.StartTime);
      const endTime = msToSrtTime(sentence.EndTime);
      const text = sentence.Text.trim();

      if (text) {
        subtitles.push({
          index: index++,
          startTime: sentence.StartTime / 1000,
          endTime: sentence.EndTime / 1000,
          text: text
        });
      }
    }
  }

  return subtitles;
};

/**
 * 毫秒转SRT时间格式
 */
const msToSrtTime = (ms) => {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const milliseconds = ms % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(milliseconds).padStart(3, '0')}`;
};

/**
 * 生成SRT文件内容
 */
const generateSrtContent = (subtitles) => {
  return subtitles.map((sub, idx) => {
    const startTime = msToSrtTime(sub.startTime * 1000);
    const endTime = msToSrtTime(sub.endTime * 1000);
    return `${idx + 1}\n${startTime} --> ${endTime}\n${sub.text}\n`;
  }).join('\n');
};

/**
 * 执行完整的ASR流程
 * @param {string} audioUrl - 音频URL
 * @param {string} outputPath - 输出SRT文件路径
 * @param {string} taskId - 任务ID
 * @returns {Promise<string>} SRT文件路径
 */
const performAsr = async (audioUrl, outputPath, taskId = null) => {
  logger.step('ASR处理', 'start', taskId);

  try {
    // 提交任务
    const asrTaskId = await submitAsrTask(audioUrl, taskId);

    // 等待完成
    const result = await waitForAsrCompletion(asrTaskId, taskId);

    // 转换为SRT
    const subtitles = convertToSrt(result);

    // 保存文件
    const srtContent = generateSrtContent(subtitles);
    fs.writeFileSync(outputPath, srtContent, 'utf8');

    logger.step('ASR处理', 'complete', taskId);
    logger.success(`字幕已保存: ${outputPath}`, taskId);

    return outputPath;
  } catch (err) {
    logger.step('ASR处理', 'fail', taskId);
    logger.error(`ASR处理失败: ${err.message}`, taskId);
    throw err;
  }
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 03_asr.js <音频URL> <输出路径>');
    process.exit(1);
  }

  const audioUrl = args[0];
  const outputPath = args[1];

  performAsr(audioUrl, outputPath)
    .then(path => {
      console.log(`字幕文件: ${path}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  performAsr,
  submitAsrTask,
  queryAsrTask,
  waitForAsrCompletion,
  convertToSrt,
  generateSrtContent
};