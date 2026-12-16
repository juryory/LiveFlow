/**
 * ASR语音识别
 * 调用腾讯云 ASR 服务生成字幕
 */

const fs = require('fs');
const tencentcloud = require('tencentcloud-sdk-nodejs');
const config = require('../config');
const logger = require('../utils/logger');
const { sleep } = require('../utils/helpers');
const { throwIfCancelled, isCancellation } = require('../utils/cancellation');

const AsrClient = tencentcloud.asr.v20190614.Client;

// 轮询心跳日志的最小间隔：长音频动辄等十几分钟，既要看得出进程还活着，又不能刷屏
const ASR_LOG_INTERVAL_MS = 60 * 1000;
// 查询状态连续失败多少次才判定整个步骤失败（网络抖动不该拖垮已提交的任务）
const ASR_MAX_QUERY_ERRORS = 5;

const ASR_STATUS_TEXT = {
  0: '排队中',
  1: '处理中',
  2: '识别成功',
  3: '识别失败'
};

let asrClient = null;
let asrClientKey = '';

const getAsrClient = () => {
  const { secretId, secretKey, region } = config.tencent;
  const { reqTimeoutSec } = config.asr;
  const clientKey = `${secretId}:${secretKey}:${region}:${reqTimeoutSec}`;

  // 设置页改过密钥/地域后必须重建 client，否则会一直用首次缓存的旧凭证
  if (!asrClient || asrClientKey !== clientKey) {
    asrClient = new AsrClient({
      credential: { secretId, secretKey },
      region,
      profile: {
        httpProfile: {
          endpoint: 'asr.tencentcloudapi.com',
          // SDK 默认不设超时，请求一旦挂住轮询循环就会永久静默卡死
          reqTimeout: reqTimeoutSec
        }
      }
    });
    asrClientKey = clientKey;
  }

  return asrClient;
};

const formatDuration = (ms) => {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}分${seconds}秒` : `${seconds}秒`;
};

const describeStatus = (status) => ASR_STATUS_TEXT[status?.Status]
  || status?.StatusStr
  || `未知状态(${status?.Status})`;

/**
 * 提交 ASR 任务
 * @param {string} audioUrl
 * @param {string|null} taskId
 * @returns {Promise<number>}
 */
const submitAsrTask = async (audioUrl, taskId = null, overrides = {}) => {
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
  // Canvas nodes may disable diarization or choose a speaker count without
  // changing the defaults used by the original command-line workflow.
  for (const key of ['EngineModelType', 'SpeakerDiarization', 'SpeakerNumber', 'HotwordList']) {
    if (overrides[key] !== undefined) params[key] = overrides[key];
  }

  const response = await client.CreateRecTask(params);
  // RequestId 是提工单时腾讯云必问的定位凭据，落到日志里以免事后查不到
  logger.info(
    `ASR 任务已提交: ${response.Data.TaskId}（RequestId: ${response.RequestId || '未返回'}）`,
    taskId
  );
  return response.Data.TaskId;
};

/**
 * 查询 ASR 任务状态（返回 SDK 原始响应，含 RequestId）
 * @param {number} asrTaskId
 * @returns {Promise<object>}
 */
const queryAsrTaskRaw = async (asrTaskId) => {
  const client = getAsrClient();
  return client.DescribeTaskStatus({ TaskId: asrTaskId });
};

/**
 * 查询 ASR 任务状态
 * @param {number} asrTaskId
 * @returns {Promise<object>}
 */
const queryAsrTask = async (asrTaskId) => {
  const response = await queryAsrTaskRaw(asrTaskId);
  return response.Data;
};

/**
 * 等待 ASR 任务完成
 *
 * 腾讯云录音文件识别对长音频要排队 + 慢跑，等十几分钟是常态。所以这里既要
 * 持续输出心跳（否则日志一片空白，没法区分"在等"和"卡死"），也要有总时长
 * 上限和取消检查点，避免循环永远转下去。
 *
 * @param {number} asrTaskId
 * @param {string|null} taskId
 * @param {object|number} options 兼容旧签名：传数字等价于 { intervalMs }
 * @returns {Promise<object>}
 */
const waitForAsrCompletion = async (asrTaskId, taskId = null, options = {}) => {
  const normalized = typeof options === 'number' ? { intervalMs: options } : (options || {});
  const intervalMs = normalized.intervalMs || config.asr.pollIntervalMs;
  const maxWaitMs = normalized.maxWaitMs || config.asr.maxWaitMs;

  const startedAt = Date.now();
  let lastLogAt = 0;
  let queryErrors = 0;

  logger.step('ASR识别', 'start', taskId);
  logger.info(
    `开始轮询 ASR 任务 ${asrTaskId}（间隔 ${Math.round(intervalMs / 1000)}秒，最长等待 ${Math.round(maxWaitMs / 60000)}分钟）`,
    taskId
  );

  while (true) {
    throwIfCancelled(taskId);

    let status;
    try {
      status = await queryAsrTask(asrTaskId);
      queryErrors = 0;
    } catch (err) {
      queryErrors += 1;
      if (queryErrors >= ASR_MAX_QUERY_ERRORS) {
        logger.step('ASR识别', 'fail', taskId);
        throw new Error(`查询 ASR 任务状态连续失败 ${queryErrors} 次: ${err.message}`);
      }
      logger.warn(
        `查询 ASR 状态失败(${queryErrors}/${ASR_MAX_QUERY_ERRORS})，${Math.round(intervalMs / 1000)}秒后重试: ${err.message}`,
        taskId
      );
      await sleep(intervalMs);
      continue;
    }

    if (status.Status === 2) {
      logger.info(`ASR 识别完成，耗时 ${formatDuration(Date.now() - startedAt)}`, taskId);
      logger.step('ASR识别', 'complete', taskId);
      return status;
    }

    if (status.Status === 3) {
      logger.step('ASR识别', 'fail', taskId);
      const errorMessage = status.ErrorMsg || status.Result || status.StatusStr || '未知错误';
      logger.error(`ASR失败详情: ${JSON.stringify(status)}`, taskId);
      throw new Error(`ASR识别失败: ${errorMessage}`);
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= maxWaitMs) {
      logger.step('ASR识别', 'fail', taskId);
      throw new Error(
        `ASR 等待超时：已等待 ${formatDuration(elapsedMs)}，任务 ${asrTaskId} 仍为「${describeStatus(status)}」。`
        + '可到腾讯云控制台查看该任务，或调大 ASR_MAX_WAIT_MS。'
      );
    }

    if (Date.now() - lastLogAt >= ASR_LOG_INTERVAL_MS) {
      lastLogAt = Date.now();
      logger.info(
        `ASR ${describeStatus(status)}，已等待 ${formatDuration(elapsedMs)}（任务 ${asrTaskId}）`,
        taskId
      );
    }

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
    if (isCancellation(err)) {
      logger.warn(`ASR 已中断: ${err.message}`, taskId);
    } else {
      logger.error(`ASR处理失败: ${err.message}`, taskId);
    }
    throw err;
  }
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);

  // 排查用：直接查已提交任务的真实状态，区分"腾讯云还在排队"和"本地循环卡死"
  if (args[0] === '--status') {
    const asrTaskId = Number(args[1]);
    if (!Number.isFinite(asrTaskId)) {
      console.log('用法: node 03_asr.js --status <ASR任务ID>');
      process.exit(1);
    }
    runCli(async () => {
      const queriedAt = new Date();
      const response = await queryAsrTaskRaw(asrTaskId);
      // 附上本地时间和 RequestId，直接可以贴进腾讯云工单
      console.log(JSON.stringify({
        QueriedAt: queriedAt.toISOString(),
        Region: config.tencent.region,
        EngineModelType: config.asr.engineModelType,
        RequestId: response.RequestId,
        ...response.Data
      }, null, 2));
    });
  } else if (args.length < 2) {
    console.log('用法: node 03_asr.js <音频URL> <输出路径>');
    console.log('   或: node 03_asr.js --status <ASR任务ID>');
    process.exit(1);
  } else {
    runCli(async () => {
      const filePath = await performAsr(args[0], args[1]);
      console.log(`字幕文件: ${filePath}`);
    });
  }
}

module.exports = {
  performAsr,
  submitAsrTask,
  queryAsrTask,
  queryAsrTaskRaw,
  waitForAsrCompletion,
  convertToSrt,
  generateSrtContent
};
