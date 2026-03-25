/**
 * 工作流调度器
 * 协调各脚本执行，支持断点续传
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir, generateTimestampDir, getBaseName } = require('../utils/helpers');
const { taskOps, stepOps, initDatabase } = require('../app/database');

// 导入各步骤脚本
const transcode = require('./01_transcode');
const uploadCos = require('./02_upload_cos');
const asr = require('./03_asr');
const splitSrt = require('./04_split_srt');
const mergeSrt = require('./05_merge_srt');
const genSummary = require('./06_gen_summary');
const mergeSummary = require('./07_merge_summary');
const genArticle = require('./08_gen_article');
const genImageArticle = require('./09_gen_image_article');
const genCover = require('./10_gen_cover');
const genTimeline = require('./11_gen_timeline');
const genClips = require('./12_gen_clips');

// 数据库初始化标志
let dbInitialized = false;

/**
 * 确保数据库已初始化
 */
const ensureDbInit = async () => {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
};

/**
 * 工作流步骤定义
 */
const WORKFLOW_STEPS = [
  { name: '转码', script: 'transcode', required: true },
  { name: '上传COS', script: 'upload', required: true },
  { name: 'ASR识别', script: 'asr', required: true },
  { name: '拆分字幕', script: 'splitSrt', required: true },
  { name: '合并字幕', script: 'mergeSrt', required: true },
  { name: '分段总结', script: 'genSummary', required: true },
  { name: '合并总结', script: 'mergeSummary', required: true },
  { name: '公众号文章', script: 'genArticle', required: false },
  { name: '生图文章', script: 'genImageArticle', required: false },
  { name: '生成配图', script: 'genCover', required: false },
  { name: '生成时间轴', script: 'genTimeline', required: false },
  { name: '短视频打点', script: 'genClips', required: false }
];

/**
 * 工作流类
 */
class Workflow {
  constructor(taskId, videoPath) {
    this.taskId = taskId;
    this.videoPath = videoPath;
    this.videoName = getBaseName(videoPath);
    this.timestamp = null;
    this.workDir = null;
    this.audioPath = null;
    this.cosUrl = null;
    this.srtPath = null;
    this.splitDir = null;
    this.mergedDir = null;
    this.summaryDir = null;
    this.mergedSummaryPath = null;
    this.articlePath = null;
    this.imageArticlePath = null;
    this.coverDir = null;
    this.timelinePath = null;
    this.clipsPath = null;
  }

  /**
   * 初始化工作目录
   */
  init() {
    this.timestamp = generateTimestampDir();
    this.workDir = path.join(config.server.uploadDir, this.timestamp);
    ensureDir(this.workDir);

    // 创建子目录
    this.splitDir = path.join(this.workDir, 'split');
    this.mergedDir = path.join(this.workDir, 'merged');
    this.summaryDir = path.join(this.workDir, 'summary');
    this.coverDir = path.join(this.workDir, 'covers');

    // 初始化步骤记录
    WORKFLOW_STEPS.forEach((step, index) => {
      stepOps.create(this.taskId, step.name, index);
    });

    logger.info(`工作目录: ${this.workDir}`, this.taskId);
  }

  /**
   * 更新进度
   */
  updateProgress(stepIndex, progress) {
    const totalSteps = WORKFLOW_STEPS.length;
    const baseProgress = Math.floor((stepIndex / totalSteps) * 100);
    const stepProgress = Math.floor(progress / totalSteps);
    taskOps.updateProgress(this.taskId, WORKFLOW_STEPS[stepIndex].name, baseProgress + stepProgress);
  }

  /**
   * 步骤1: 视频转码
   */
  async stepTranscode() {
    const stepIndex = 0;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.audioPath = await transcode.transcode(this.videoPath, this.workDir, this.taskId);
      stepOps.complete(stepRecord.id, this.audioPath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤2: 上传COS
   */
  async stepUpload() {
    const stepIndex = 1;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.cosUrl = await uploadCos.uploadAudio(this.audioPath, this.timestamp, this.taskId);
      stepOps.complete(stepRecord.id, this.cosUrl);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤3: ASR识别
   */
  async stepAsr() {
    const stepIndex = 2;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.srtPath = path.join(this.workDir, `${this.videoName}.srt`);
      await asr.performAsr(this.cosUrl, this.srtPath, this.taskId);
      stepOps.complete(stepRecord.id, this.srtPath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤4: 拆分字幕
   */
  async stepSplitSrt() {
    const stepIndex = 3;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      await splitSrt.splitSrt(this.srtPath, this.splitDir, this.taskId);
      stepOps.complete(stepRecord.id, this.splitDir);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤5: 合并字幕
   */
  async stepMergeSrt() {
    const stepIndex = 4;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      await mergeSrt.mergeSrt(this.splitDir, this.mergedDir, this.taskId);
      stepOps.complete(stepRecord.id, this.mergedDir);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤6: 生成分段总结
   */
  async stepGenSummary() {
    const stepIndex = 5;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      await genSummary.generateSummary(this.mergedDir, this.summaryDir, this.taskId);
      stepOps.complete(stepRecord.id, this.summaryDir);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤7: 合并总结
   */
  async stepMergeSummary() {
    const stepIndex = 6;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.mergedSummaryPath = path.join(this.workDir, 'full_summary.md');
      await mergeSummary.mergeSummary(this.summaryDir, this.mergedSummaryPath, this.taskId);
      stepOps.complete(stepRecord.id, this.mergedSummaryPath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      throw err;
    }
  }

  /**
   * 步骤8: 生成公众号文章
   */
  async stepGenArticle() {
    const stepIndex = 7;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.articlePath = path.join(this.workDir, 'article.md');
      await genArticle.generateArticle(this.mergedSummaryPath, this.articlePath, this.taskId);
      stepOps.complete(stepRecord.id, this.articlePath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      // 非必需步骤，继续
      return false;
    }
  }

  /**
   * 步骤9: 生成生图文章
   */
  async stepGenImageArticle() {
    const stepIndex = 8;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.imageArticlePath = path.join(this.workDir, 'image_article.md');
      await genImageArticle.generateImageArticle(this.mergedSummaryPath, this.imageArticlePath, this.taskId);
      stepOps.complete(stepRecord.id, this.imageArticlePath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      // 非必需步骤，继续
      return false;
    }
  }

  /**
   * 步骤10: 生成配图
   */
  async stepGenCover() {
    const stepIndex = 9;
    const step = WORKFLOW_STEPS[stepIndex];

    if (!this.imageArticlePath || !fs.existsSync(this.imageArticlePath)) {
      logger.warn('跳过配图生成：没有生图文章', this.taskId);
      return false;
    }

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      await genCover.generateCover(this.imageArticlePath, this.coverDir, this.taskId);
      stepOps.complete(stepRecord.id, this.coverDir);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      // 非必需步骤，继续
      return false;
    }
  }

  /**
   * 步骤11: 生成时间轴
   */
  async stepGenTimeline() {
    const stepIndex = 10;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.timelinePath = path.join(this.workDir, 'timeline.md');
      // 使用合并后的完整字幕
      const fullSrtPath = path.join(this.workDir, 'full_srt.txt');
      await mergeSrt.mergeAllSrt(this.splitDir, fullSrtPath, this.taskId);
      await genTimeline.generateTimeline(fullSrtPath, this.timelinePath, this.taskId);
      stepOps.complete(stepRecord.id, this.timelinePath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      // 非必需步骤，继续
      return false;
    }
  }

  /**
   * 步骤12: 生成短视频打点
   */
  async stepGenClips() {
    const stepIndex = 11;
    const step = WORKFLOW_STEPS[stepIndex];

    logger.step(step.name, 'start', this.taskId);
    const stepRecord = stepOps.getByTask(this.taskId)[stepIndex];
    stepOps.start(stepRecord.id);

    try {
      this.clipsPath = path.join(this.workDir, 'clips.md');
      const fullSrtPath = path.join(this.workDir, 'full_srt.txt');
      if (!fs.existsSync(fullSrtPath)) {
        await mergeSrt.mergeAllSrt(this.splitDir, fullSrtPath, this.taskId);
      }
      await genClips.generateClips(fullSrtPath, this.clipsPath, this.taskId);
      stepOps.complete(stepRecord.id, this.clipsPath);
      this.updateProgress(stepIndex, 100);
      return true;
    } catch (err) {
      stepOps.fail(stepRecord.id, err.message);
      // 非必需步骤，继续
      return false;
    }
  }

  /**
   * 执行完整工作流
   */
  async run() {
    // 确保数据库已初始化
    await ensureDbInit();

    logger.info('开始工作流', this.taskId);
    taskOps.update(this.taskId, { status: 'processing' });

    try {
      this.init();

      // 必需步骤
      await this.stepTranscode();
      await this.stepUpload();
      await this.stepAsr();
      await this.stepSplitSrt();
      await this.stepMergeSrt();
      await this.stepGenSummary();
      await this.stepMergeSummary();

      // 可选步骤
      await this.stepGenArticle();
      await this.stepGenImageArticle();
      await this.stepGenCover();
      await this.stepGenTimeline();
      await this.stepGenClips();

      // 完成
      taskOps.update(this.taskId, {
        status: 'completed',
        progress: 100
      });

      logger.success('工作流完成', this.taskId);

      return {
        success: true,
        workDir: this.workDir,
        outputs: {
          audio: this.audioPath,
          srt: this.srtPath,
          summary: this.mergedSummaryPath,
          article: this.articlePath,
          imageArticle: this.imageArticlePath,
          covers: this.coverDir,
          timeline: this.timelinePath,
          clips: this.clipsPath
        }
      };
    } catch (err) {
      taskOps.update(this.taskId, {
        status: 'failed',
        error_message: err.message
      });

      logger.error(`工作流失败: ${err.message}`, this.taskId);

      return {
        success: false,
        error: err.message,
        workDir: this.workDir
      };
    }
  }
}

/**
 * 创建并运行工作流
 */
const runWorkflow = async (taskId, videoPath) => {
  const workflow = new Workflow(taskId, videoPath);
  return await workflow.run();
};

// 命令行调用
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node workflow.js <视频文件路径> [任务ID]');
    process.exit(1);
  }

  const videoPath = args[0];
  const taskId = args[1] || require('uuid').v4();

  // 主函数
  (async () => {
    try {
      // 初始化数据库
      await ensureDbInit();

      // 创建任务记录
      taskOps.create(taskId, require('path').basename(videoPath), videoPath);

      // 运行工作流
      const result = await runWorkflow(taskId, videoPath);
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.success ? 0 : 1);
    } catch (err) {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    }
  })();
}

module.exports = {
  Workflow,
  runWorkflow,
  WORKFLOW_STEPS
};