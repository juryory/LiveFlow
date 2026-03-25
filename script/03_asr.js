/**
 * ASR语音识别
 * 调用腾讯云 ASR 服务生成字幕
 */

const fs = require('fs');
const tencentcloud = require('tencentcloud-sdk-nodejs');
const config = require('../config');
const logger = require('../utils/logger');
const { sleep } = require('../utils/helpers');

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
 * 提交 ASR 任务
 * @param {string} audioUrl
 * @param {string|null} taskId
 * @returns {Promise<number>}
 */
const submitAsrTask = async (audioUrl, taskId = null) => {
  const client = getAsrClient();

  logger.info(`提交 ASR 任务: ${audioUrl}`, taskId);

  const params = {
    SourceType: 0,
    Url: audioUrl,
    EngineModelType: config.asr.engineModelType,
    ChannelNum: 1,
    ResTextFormat: 3,
    SpeakerDiarization: 1,
    SentenceMaxLength: 0
  };

  const response = await client.CreateRecTask(params);
  logger.info(`ASR 任务已提交: ${response.Data.TaskId}`, taskId);
  return response.Data.TaskId;
};

/**
 * 查询 ASR 任务状态
 * @param {number} asrTaskId
 * @returns {Promise<object>}
 */
const queryAsrTask = async (asrTaskId) => {
  const client = getAsrClient();
  const response = await client.DescribeTaskStatus({ TaskId: asrTaskId });
  return response.Data;
};

/**
 * 等待 ASR 任务完成
 * @param {number} asrTaskId
 * @param {string|null} taskId
 * @param {number} intervalMs
 * @returns {Promise<object>}
 */
const waitForAsrCompletion = async (asrTaskId, taskId = null, intervalMs = 5000) => {
  logger.step('ASR识别', 'start', taskId);

  while (true) {
    const status = await queryAsrTask(asrTaskId);

    if (status.Status === 2) {
      logger.step('ASR识别', 'complete', taskId);
      return status;
    }

    if (status.Status === 3) {
      logger.step('ASR识别', 'fail', taskId);
      const errorMessage = status.ErrorMsg || status.Result || status.StatusStr || '未知错误';
      logger.error(`ASR失败详情: ${JSON.stringify(status)}`, taskId);
      throw new Error(`ASR识别失败: ${errorMessage}`);
    }

    logger.debug(`ASR进度: ${status.StatusStr || status.Status}`, taskId);
    await sleep(intervalMs);
  }
};

const sentenceToSubtitle = (sentence, index) => {
  const startMs = Number(sentence?.StartMs ?? sentence?.StartTime);
  const endMs = Number(sentence?.EndMs ?? sentence?.EndTime);
  const text = String(
    sentence?.FinalSentence
    || sentence?.Text
    || sentence?.SliceSentence
    || ''
  ).trim();

  if (!text || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return null;
  }

  return {
    index,
    startTime: startMs / 1000,
    endTime: endMs / 1000,
    text
  };
};

/**
 * 将 ASR 结果转换为字幕结构
 * 同时兼容新返回结构 ResultDetail 和旧返回结构 Result.SentenceInfo
 * @param {object} result
 * @returns {Array<{index:number,startTime:number,endTime:number,text:string}>}
 */
const convertToSrt = (result) => {
  const detailList = Array.isArray(result?.ResultDetail)
    ? result.ResultDetail
    : Array.isArray(result?.Result?.SentenceInfo)
      ? result.Result.SentenceInfo
      : [];

  const subtitles = [];
  let index = 1;

  for (const sentence of detailList) {
    const subtitle = sentenceToSubtitle(sentence, index);
    if (!subtitle) continue;
    subtitles.push(subtitle);
    index += 1;
  }

  return subtitles;
};

const msToSrtTime = (ms) => {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const milliseconds = ms % 1000;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(milliseconds).padStart(3, '0')}`;
};

const generateSrtContent = (subtitles) => {
  return subtitles.map((sub, idx) => {
    const startTime = msToSrtTime(sub.startTime * 1000);
    const endTime = msToSrtTime(sub.endTime * 1000);
    return `${idx + 1}\n${startTime} --> ${endTime}\n${sub.text}\n`;
  }).join('\n');
};

/**
 * 执行完整的 ASR 流程
 * @param {string} audioUrl
 * @param {string} outputPath
 * @param {string|null} taskId
 * @returns {Promise<string>}
 */
const performAsr = async (audioUrl, outputPath, taskId = null) => {
  logger.step('ASR处理', 'start', taskId);

  try {
    const asrTaskId = await submitAsrTask(audioUrl, taskId);
    const result = await waitForAsrCompletion(asrTaskId, taskId);
    const subtitles = convertToSrt(result);

    if (subtitles.length === 0) {
      throw new Error('ASR 已完成，但未返回可用字幕结果');
    }

    fs.writeFileSync(outputPath, generateSrtContent(subtitles), 'utf8');

    logger.step('ASR处理', 'complete', taskId);
    logger.success(`字幕已保存: ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step('ASR处理', 'fail', taskId);
    logger.error(`ASR处理失败: ${err.message}`, taskId);
    throw err;
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 03_asr.js <音频URL> <输出路径>');
    process.exit(1);
  }

  const audioUrl = args[0];
  const outputPath = args[1];

  performAsr(audioUrl, outputPath)
    .then((filePath) => {
      console.log(`字幕文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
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
