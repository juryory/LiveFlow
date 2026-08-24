/**
 * Workflow runner with resumable step execution.
 */

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const {
  ensureDir,
  generateTimestampDir,
  getBaseName,
  readJsonFile,
  writeJsonFile
} = require('../utils/helpers');
const { taskOps, stepOps, initDatabase, settingsOps } = require('../app/database');
const { settingsStore } = require('../config/settingsStore');
const { throwIfCancelled, clearCancel, isCancellation } = require('../utils/cancellation');
const aiConfig = require('../config/ai');
const uploadCos = require('./02_upload_cos');
const transcode = require('./01_transcode');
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
const renderHtml = require('./13_render_html');
const genShortSubtitle = require('./15_gen_short_subtitle');
const genHtmlArticle = require('./16_gen_html_article');
const renderLongImage = require('./17_render_long_image');

let dbInitialized = false;

const WORKFLOW_STEPS = [
  { key: 'transcode', order: 0, name: '转码' },
  { key: 'upload', order: 1, name: '上传COS' },
  { key: 'asr', order: 2, name: 'ASR识别' },
  { key: 'split_srt', order: 3, name: '拆分字幕' },
  { key: 'short_subtitle', order: 4, name: '短视频逐字稿' },
  { key: 'merge_srt', order: 5, name: '两两合并字幕' },
  { key: 'summary_parts', order: 6, name: '分段总结', taskKey: 'summary' },
  { key: 'full_transcript', order: 7, name: '生成完整字幕' },
  { key: 'summary_merge', order: 8, name: '合并总结' },
  { key: 'clips_parts', order: 9, name: '分段短视频打点', taskKey: 'clips' },
  { key: 'timeline_parts', order: 10, name: '分段时间轴', taskKey: 'timeline' },
  { key: 'clips_merge', order: 11, name: '合并短视频打点' },
  { key: 'timeline_merge', order: 12, name: '合并时间轴' },
  { key: 'article', order: 13, name: '生成公众号文章1', taskKey: 'article' },
  { key: 'article2', order: 14, name: '生成公众号文章2', taskKey: 'article2' },
  { key: 'image_article', order: 15, name: '生成生图文章', taskKey: 'imageArticle' },
  // 音频降噪：只依赖原声，转码一完就在后台并行启动，贯穿整个后续流程；软失败不阻断
  { key: 'denoise_audio', order: 16, name: '音频降噪', soft: true },
  // 配图为图片生成，中转/网关偶发超时(524)不应拖垮已完成的文本产物，故设为软失败
  { key: 'cover', order: 17, name: '生成配图', taskKey: 'cover', soft: true },
  { key: 'image_cover', order: 18, name: '生成生图文章配图', taskKey: 'cover', soft: true },
  // HTML 长图：以公众号文章2 为素材、参照参考网页风格生成单文件 HTML；软失败不阻断
  { key: 'html_article', order: 19, name: '生成HTML长图', taskKey: 'htmlArticle', soft: true }
];

const STEP_KEY_MAP = new Map(WORKFLOW_STEPS.map((step) => [step.key, step]));
const PARALLEL_STEP_GROUPS = [
  ['split_srt', 'short_subtitle'],
  ['merge_srt', 'summary_parts', 'full_transcript'],
  ['summary_merge', 'clips_parts', 'timeline_parts'],
  ['clips_merge', 'timeline_merge', 'article', 'article2', 'image_article']
];
const PARALLEL_STEP_GROUP_MAP = new Map(
  PARALLEL_STEP_GROUPS.flatMap((group) => group.map((key) => [key, group]))
);

async function ensureDbInit() {
  if (!dbInitialized) {
    await initDatabase();
    settingsStore.init(settingsOps);
    dbInitialized = true;
  }
}

function getStepByKey(stepKey) {
  return STEP_KEY_MAP.get(stepKey) || null;
}

function getStepIndex(stepKey) {
  const step = getStepByKey(stepKey);
  return step ? step.order : -1;
}

function fileExists(filePath) {
  return Boolean(filePath) && fs.existsSync(filePath) && fs.statSync(filePath).isFile();
}

function dirExists(dirPath) {
  return Boolean(dirPath) && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
}

function pathExists(targetPath) {
  return Boolean(targetPath) && fs.existsSync(targetPath);
}

function removePathSafe(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) return;
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function toAbsoluteFolderName(task) {
  const workDir = task.work_dir || path.dirname(task.video_path);
  return path.basename(workDir);
}

function calculateProgress(taskId) {
  const steps = stepOps.getByTask(taskId);
  if (steps.length === 0) return 0;
  const completedCount = steps.filter((step) => step.status === 'completed').length;
  return Math.round((completedCount / steps.length) * 100);
}

// 后台降噪跨 run 存活：主流程失败后任务要能立刻重试，此时降噪往往还在跑。
// 用模块级表让新一轮 run 认领同一个降噪，既不会重复启动，也不会被重试清掉。
const denoiseBackgroundTasks = new Map();

function findResumeStepKey(taskId) {
  const steps = stepOps.getByTask(taskId);
  if (steps.length === 0) {
    return WORKFLOW_STEPS[0].key;
  }

  const failed = steps.find((step) => step.status === 'failed');
  if (failed) {
    return failed.step_key;
  }

  const firstUnfinished = steps.find((step) => step.status !== 'completed');
  if (firstUnfinished) {
    return firstUnfinished.step_key;
  }

  return WORKFLOW_STEPS[0].key;
}

class Workflow {
  constructor(task, options = {}) {
    this.taskId = task.id;
    this.task = task;
    this.videoPath = task.video_path;
    this.videoName = getBaseName(this.videoPath);
    this.mode = String(options.mode || 'full');
    this.startFromStep = options.startFromStep || null;
    this.endAtStep = options.endAtStep || null;
    this.forceSteps = Array.from(new Set(Array.isArray(options.forceSteps) ? options.forceSteps : []));
    this.skipSteps = new Set(Array.isArray(options.skipSteps) ? options.skipSteps : []);
    this.runtimeStepMeta = {};
    this.uploadedOutputs = {};
    this.lastExecutedStep = null;
    this.stateCache = readJsonFile(task.state_path || path.join(path.dirname(this.videoPath), 'workflow-state.json')) || {};
    this.initPaths(task);
  }

  initPaths(task) {
    const derivedWorkDir = task.work_dir || path.dirname(this.videoPath);
    this.workDir = derivedWorkDir;
    this.statePath = task.state_path || path.join(derivedWorkDir, 'workflow-state.json');

    const existingTimestamp = path.basename(derivedWorkDir);
    this.timestamp = /^\d{8}_\d{6}$/.test(existingTimestamp) ? existingTimestamp : generateTimestampDir();

    this.audioPath = path.join(this.workDir, `${this.videoName}.mp3`);
    this.srtPath = path.join(this.workDir, `${this.videoName}.srt`);
    this.shortSubtitlePath = path.join(this.workDir, `${this.videoName}-短视频字幕.srt`);
    this.splitDir = path.join(this.workDir, '拆分字幕');
    this.mergedDir = path.join(this.splitDir, '合并字幕');
    this.summaryDir = path.join(this.workDir, '分段总结');
    this.fullTranscriptPath = path.join(this.splitDir, '__完整字幕.txt');
    this.mergedSummaryPath = path.join(this.workDir, `${this.videoName}-分段总结.md`);
    this.articlePath = path.join(this.workDir, `${this.videoName}-公众号文章1.md`);
    this.articleHtmlPath = path.join(this.workDir, `${this.videoName}-公众号文章1.html`);
    this.article2Path = path.join(this.workDir, `${this.videoName}-公众号文章2.md`);
    this.article2HtmlPath = path.join(this.workDir, `${this.videoName}-公众号文章2.html`);
    this.imageArticlePath = path.join(this.workDir, `${this.videoName}-生图文章.md`);
    this.htmlArticlePath = path.join(this.workDir, `${this.videoName}-HTML长图.html`);
    this.htmlImagePath = path.join(this.workDir, `${this.videoName}-HTML长图.png`);
    this.denoiseAudioPath = path.join(this.workDir, `${this.videoName}-降噪.mp3`);
    this.coverPath = path.join(this.workDir, `${this.videoName}-公众号配图.jpg`);
    this.imageCoverPath = path.join(this.workDir, `${this.videoName}-生图文章配图.jpg`);
    this.timelineDir = path.join(this.workDir, '分段时间轴');
    this.timelinePath = path.join(this.workDir, `${this.videoName}-时间轴.md`);
    this.clipsDir = path.join(this.workDir, '分段短视频打点');
    this.clipsPath = path.join(this.workDir, `${this.videoName}-短视频打点.md`);
    this.cosUrl = null;
  }

  async init() {
    await ensureDbInit();
    ensureDir(this.workDir);
    stepOps.ensureForTask(this.taskId, WORKFLOW_STEPS);
    taskOps.update(this.taskId, {
      work_dir: this.workDir,
      state_path: this.statePath,
      run_mode: this.mode
    });
    this.hydrateFromStoredState();
    this.syncState({
      status: this.task.status || 'pending',
      runMode: this.mode,
      lastExecutedStep: this.lastExecutedStep
    });
  }

  hydrateFromStoredState() {
    const manifest = readJsonFile(this.statePath) || this.stateCache || {};
    this.stateCache = manifest;
    this.uploadedOutputs = manifest?.artifacts?.cosOutputs || {};
    this.lastExecutedStep = manifest?.lastExecutedStep || null;

    const previousStepMap = new Map(
      Array.isArray(manifest?.steps)
        ? manifest.steps.map((step) => [step.stepKey, step])
        : []
    );

    for (const [stepKey, stepState] of previousStepMap.entries()) {
      this.runtimeStepMeta[stepKey] = {
        inputPaths: Array.isArray(stepState.inputPaths) ? stepState.inputPaths : [],
        outputPaths: Array.isArray(stepState.outputPaths) ? stepState.outputPaths : []
      };
    }

    const rows = new Map(stepOps.getByTask(this.taskId).map((step) => [step.step_key, step]));
    const artifactState = manifest.artifacts || {};

    if (fileExists(rows.get('transcode')?.output_path)) {
      this.audioPath = rows.get('transcode').output_path;
    } else if (fileExists(artifactState.audioPath)) {
      this.audioPath = artifactState.audioPath;
    }

    if (rows.get('upload')?.output_path) {
      this.cosUrl = rows.get('upload').output_path;
    } else if (artifactState.cosUrl) {
      this.cosUrl = artifactState.cosUrl;
    }

    if (fileExists(rows.get('asr')?.output_path)) {
      this.srtPath = rows.get('asr').output_path;
    } else if (fileExists(artifactState.srtPath)) {
      this.srtPath = artifactState.srtPath;
    }

    if (fileExists(rows.get('short_subtitle')?.output_path)) {
      this.shortSubtitlePath = rows.get('short_subtitle').output_path;
    } else if (fileExists(artifactState.shortSubtitlePath)) {
      this.shortSubtitlePath = artifactState.shortSubtitlePath;
    }

    if (dirExists(rows.get('split_srt')?.output_path)) {
      this.splitDir = rows.get('split_srt').output_path;
      this.mergedDir = path.join(this.splitDir, '合并字幕');
      this.fullTranscriptPath = artifactState.fullTranscriptPath || path.join(this.splitDir, '__完整字幕.txt');
    } else if (dirExists(artifactState.splitDir)) {
      this.splitDir = artifactState.splitDir;
      this.mergedDir = artifactState.mergedDir || path.join(this.splitDir, '合并字幕');
      this.fullTranscriptPath = artifactState.fullTranscriptPath || path.join(this.splitDir, '__完整字幕.txt');
    }

    if (dirExists(rows.get('merge_srt')?.output_path)) {
      this.mergedDir = rows.get('merge_srt').output_path;
    } else if (dirExists(artifactState.mergedDir)) {
      this.mergedDir = artifactState.mergedDir;
    }

    if (dirExists(rows.get('summary_parts')?.output_path)) {
      this.summaryDir = rows.get('summary_parts').output_path;
    } else if (dirExists(artifactState.summaryDir)) {
      this.summaryDir = artifactState.summaryDir;
    }

    if (fileExists(rows.get('summary_merge')?.output_path)) {
      this.mergedSummaryPath = rows.get('summary_merge').output_path;
    } else if (fileExists(artifactState.mergedSummaryPath)) {
      this.mergedSummaryPath = artifactState.mergedSummaryPath;
    }

    if (fileExists(rows.get('article')?.output_path)) {
      this.articlePath = rows.get('article').output_path;
    } else if (fileExists(artifactState.articlePath)) {
      this.articlePath = artifactState.articlePath;
    }

    if (fileExists(artifactState.articleHtmlPath)) {
      this.articleHtmlPath = artifactState.articleHtmlPath;
    }

    if (fileExists(rows.get('article2')?.output_path)) {
      this.article2Path = rows.get('article2').output_path;
    } else if (fileExists(artifactState.article2Path)) {
      this.article2Path = artifactState.article2Path;
    }

    if (fileExists(artifactState.article2HtmlPath)) {
      this.article2HtmlPath = artifactState.article2HtmlPath;
    }

    if (fileExists(rows.get('image_article')?.output_path)) {
      this.imageArticlePath = rows.get('image_article').output_path;
    } else if (fileExists(artifactState.imageArticlePath)) {
      this.imageArticlePath = artifactState.imageArticlePath;
    }

    if (fileExists(rows.get('denoise_audio')?.output_path)) {
      this.denoiseAudioPath = rows.get('denoise_audio').output_path;
    } else if (fileExists(artifactState.denoiseAudioPath)) {
      this.denoiseAudioPath = artifactState.denoiseAudioPath;
    }

    if (fileExists(rows.get('cover')?.output_path)) {
      this.coverPath = rows.get('cover').output_path;
    } else if (fileExists(artifactState.coverPath)) {
      this.coverPath = artifactState.coverPath;
    }

    if (fileExists(rows.get('image_cover')?.output_path)) {
      this.imageCoverPath = rows.get('image_cover').output_path;
    } else if (fileExists(artifactState.imageCoverPath)) {
      this.imageCoverPath = artifactState.imageCoverPath;
    }

    if (fileExists(rows.get('html_article')?.output_path)) {
      this.htmlArticlePath = rows.get('html_article').output_path;
    } else if (fileExists(artifactState.htmlArticlePath)) {
      this.htmlArticlePath = artifactState.htmlArticlePath;
    }

    if (fileExists(artifactState.htmlImagePath)) {
      this.htmlImagePath = artifactState.htmlImagePath;
    }

    if (dirExists(rows.get('timeline_parts')?.output_path)) {
      this.timelineDir = rows.get('timeline_parts').output_path;
    } else if (dirExists(artifactState.timelineDir)) {
      this.timelineDir = artifactState.timelineDir;
    }

    if (fileExists(rows.get('timeline_merge')?.output_path)) {
      this.timelinePath = rows.get('timeline_merge').output_path;
    } else if (fileExists(artifactState.timelinePath)) {
      this.timelinePath = artifactState.timelinePath;
    }

    if (dirExists(rows.get('clips_parts')?.output_path)) {
      this.clipsDir = rows.get('clips_parts').output_path;
    } else if (dirExists(artifactState.clipsDir)) {
      this.clipsDir = artifactState.clipsDir;
    }

    if (fileExists(rows.get('clips_merge')?.output_path)) {
      this.clipsPath = rows.get('clips_merge').output_path;
    } else if (fileExists(artifactState.clipsPath)) {
      this.clipsPath = artifactState.clipsPath;
    }

    if (fileExists(artifactState.fullTranscriptPath)) {
      this.fullTranscriptPath = artifactState.fullTranscriptPath;
    }
  }

  resolveRange() {
    if (this.mode === 'full') {
      return {
        startIndex: 0,
        endIndex: WORKFLOW_STEPS.length - 1
      };
    }

    const startIndex = getStepIndex(this.startFromStep);
    if (startIndex < 0) {
      throw new Error('缺少有效的 startFromStep');
    }

    if (this.mode === 'step_only') {
      if (this.endAtStep && this.endAtStep !== this.startFromStep) {
        throw new Error('step_only 模式要求 startFromStep 与 endAtStep 相同');
      }

      return {
        startIndex,
        endIndex: startIndex
      };
    }

    const endIndex = this.endAtStep ? getStepIndex(this.endAtStep) : WORKFLOW_STEPS.length - 1;
    if (endIndex < startIndex) {
      throw new Error('endAtStep 不能早于 startFromStep');
    }

    return {
      startIndex,
      endIndex
    };
  }

  validateAiBindings(startIndex, endIndex) {
    const taskKeys = Array.from(new Set(
      WORKFLOW_STEPS
        .slice(startIndex, endIndex + 1)
        .filter((step) => !this.skipSteps.has(step.key))
        .map((step) => step.taskKey)
        .filter(Boolean)
    ));

    const errors = [];
    for (const taskKey of taskKeys) {
      try {
        aiConfig.getTaskModel(taskKey);
      } catch (err) {
        errors.push(err.message);
      }
    }

    if (errors.length > 0) {
      throw new Error(`模型配置不完整: ${errors.join('；')}`);
    }
  }

  buildInvalidationSet(startIndex) {
    const keys = new Set();

    for (let index = startIndex; index < WORKFLOW_STEPS.length; index += 1) {
      keys.add(WORKFLOW_STEPS[index].key);
    }

    for (const forceStepKey of this.forceSteps) {
      const forceIndex = getStepIndex(forceStepKey);
      if (forceIndex < 0) continue;
      for (let index = forceIndex; index < WORKFLOW_STEPS.length; index += 1) {
        keys.add(WORKFLOW_STEPS[index].key);
      }
    }

    // 降噪只依赖原声，排在 order 16 是执行顺序而非依赖关系。从中间步骤重跑时
    // 不该顺带作废它，否则每次重试都要白跑一遍几十分钟的降噪。
    // 只有重跑到转码（原声本身要重来）或显式指定重跑降噪时才作废。
    if (startIndex > getStepIndex('transcode') && !this.forceSteps.includes('denoise_audio')) {
      keys.delete('denoise_audio');
    }

    return keys;
  }

  clearStepArtifacts(stepKey) {
    switch (stepKey) {
      case 'upload':
        this.cosUrl = null;
        break;
      default:
        break;
    }

    delete this.uploadedOutputs[stepKey];
  }

  getCleanupPaths(stepKey) {
    switch (stepKey) {
      case 'transcode':
        // Don't delete the source file if audioPath and videoPath point to the same file
        // (e.g. uploading an .mp3 whose output name would be identical to the input)
        return path.resolve(this.audioPath) !== path.resolve(this.videoPath)
          ? [this.audioPath]
          : [];
      case 'upload':
        return [];
      case 'asr':
        return [this.srtPath];
      case 'short_subtitle':
        return [this.shortSubtitlePath];
      case 'split_srt':
        return [this.splitDir];
      case 'merge_srt':
        return [this.mergedDir];
      case 'summary_parts':
        return [this.summaryDir];
      case 'full_transcript':
        return [this.fullTranscriptPath];
      case 'summary_merge':
        return [this.mergedSummaryPath];
      case 'article':
        return [this.articlePath, this.articleHtmlPath];
      case 'article2':
        return [this.article2Path, this.article2HtmlPath];
      case 'image_article':
        return [this.imageArticlePath];
      case 'denoise_audio':
        return [this.denoiseAudioPath];
      case 'cover':
        return [this.coverPath];
      case 'image_cover':
        return [this.imageCoverPath];
      case 'html_article':
        return [this.htmlArticlePath, this.htmlImagePath];
      case 'timeline_parts':
        return [this.timelineDir];
      case 'timeline_merge':
        return [this.timelinePath];
      case 'clips_parts':
        return [this.clipsDir];
      case 'clips_merge':
        return [this.clipsPath];
      default:
        return [];
    }
  }

  invalidateFrom(startIndex) {
    let stepKeys = Array.from(this.buildInvalidationSet(startIndex));

    // 降噪还在后台跑，不能删它的产物、也不能重置它的步骤状态，
    // 否则正在写盘的任务会被半途作废，且结束时又把状态改回 completed
    if (denoiseBackgroundTasks.has(this.taskId)) {
      stepKeys = stepKeys.filter((key) => key !== 'denoise_audio');
    }

    const defs = WORKFLOW_STEPS
      .filter((step) => stepKeys.includes(step.key))
      .sort((left, right) => right.order - left.order);

    for (const step of defs) {
      for (const targetPath of this.getCleanupPaths(step.key)) {
        removePathSafe(targetPath);
      }
      this.clearStepArtifacts(step.key);
    }

    stepOps.resetByTaskKeys(this.taskId, stepKeys);
    taskOps.update(this.taskId, {
      current_step: null,
      progress: calculateProgress(this.taskId),
      error_message: null
    });
    this.syncState({
      status: 'pending',
      runMode: this.mode,
      lastExecutedStep: this.lastExecutedStep
    });
  }

  getDependencies(stepKey) {
    switch (stepKey) {
      case 'transcode':
        return [{ label: '媒体文件', type: 'file', value: this.videoPath }];
      case 'upload':
        return [{ label: '音频文件', type: 'file', value: this.audioPath }];
      case 'asr':
        return [{ label: 'COS 音频地址', type: 'value', value: this.cosUrl }];
      case 'short_subtitle':
        return [{ label: '字幕文件', type: 'file', value: this.srtPath }];
      case 'split_srt':
        return [{ label: '字幕文件', type: 'file', value: this.srtPath }];
      case 'merge_srt':
        return [
          { label: '拆分字幕目录', type: 'dir', value: this.splitDir },
          { label: 'metadata.json', type: 'file', value: path.join(this.splitDir, 'metadata.json') }
        ];
      case 'summary_parts':
        return [{ label: '拆分字幕目录', type: 'dir', value: this.splitDir }];
      case 'full_transcript':
        return [
          { label: '拆分字幕目录', type: 'dir', value: this.splitDir },
          { label: 'metadata.json', type: 'file', value: path.join(this.splitDir, 'metadata.json') }
        ];
      case 'summary_merge':
        return [{ label: '分段总结目录', type: 'dir', value: this.summaryDir }];
      case 'article':
      case 'article2':
      case 'image_article':
        return [{ label: '合并总结文件', type: 'file', value: this.mergedSummaryPath }];
      case 'denoise_audio':
        return [{ label: '音频文件', type: 'file', value: this.audioPath }];
      case 'cover':
        return [{ label: '公众号文章2', type: 'file', value: this.article2Path }];
      case 'image_cover':
        return [{ label: '生图文章', type: 'file', value: this.imageArticlePath }];
      case 'html_article':
        return [{ label: '公众号文章2', type: 'file', value: this.article2Path }];
      case 'timeline_parts':
      case 'clips_parts':
        return [
          { label: '两两合并字幕目录', type: 'dir', value: this.mergedDir },
          { label: '两两合并 metadata.json', type: 'file', value: path.join(this.mergedDir, 'metadata.json') }
        ];
      case 'timeline_merge':
        return [{ label: '分段时间轴目录', type: 'dir', value: this.timelineDir }];
      case 'clips_merge':
        return [{ label: '分段短视频打点目录', type: 'dir', value: this.clipsDir }];
      default:
        return [];
    }
  }

  getStepOutputPaths(stepKey) {
    switch (stepKey) {
      case 'transcode':
        return [this.audioPath];
      case 'upload':
        return this.cosUrl ? [this.cosUrl] : [];
      case 'asr':
        return [this.srtPath];
      case 'short_subtitle':
        return [this.shortSubtitlePath];
      case 'split_srt':
        return [this.splitDir];
      case 'merge_srt':
        return [this.mergedDir];
      case 'summary_parts':
        return [this.summaryDir];
      case 'full_transcript':
        return [this.fullTranscriptPath];
      case 'summary_merge':
        return [this.mergedSummaryPath];
      case 'article':
        return [this.articlePath, this.articleHtmlPath].filter(Boolean);
      case 'article2':
        return [this.article2Path, this.article2HtmlPath].filter(Boolean);
      case 'image_article':
        return [this.imageArticlePath];
      case 'denoise_audio':
        return [this.denoiseAudioPath];
      case 'cover':
        return [this.coverPath];
      case 'image_cover':
        return [this.imageCoverPath];
      case 'html_article':
        return [this.htmlArticlePath, this.htmlImagePath].filter(Boolean);
      case 'timeline_parts':
        return [this.timelineDir];
      case 'timeline_merge':
        return [this.timelinePath].filter(Boolean);
      case 'clips_parts':
        return [this.clipsDir];
      case 'clips_merge':
        return [this.clipsPath].filter(Boolean);
      default:
        return [];
    }
  }

  validateStepDependencies(stepKey) {
    const missing = [];

    for (const dependency of this.getDependencies(stepKey)) {
      if (dependency.type === 'file' && !fileExists(dependency.value)) {
        missing.push(`${dependency.label}: ${dependency.value}`);
      }
      if (dependency.type === 'dir' && !dirExists(dependency.value)) {
        missing.push(`${dependency.label}: ${dependency.value}`);
      }
      if (dependency.type === 'value' && !dependency.value) {
        missing.push(`${dependency.label}`);
      }
    }

    if (missing.length > 0) {
      throw new Error(`缺少依赖输入，无法执行 ${getStepByKey(stepKey).name}: ${missing.join('；')}`);
    }
  }

  buildArtifactsSnapshot() {
    return {
      videoPath: this.videoPath,
      audioPath: fileExists(this.audioPath) ? this.audioPath : null,
      cosUrl: this.cosUrl || null,
      srtPath: fileExists(this.srtPath) ? this.srtPath : null,
      shortSubtitlePath: fileExists(this.shortSubtitlePath) ? this.shortSubtitlePath : null,
      splitDir: dirExists(this.splitDir) ? this.splitDir : null,
      mergedDir: dirExists(this.mergedDir) ? this.mergedDir : null,
      summaryDir: dirExists(this.summaryDir) ? this.summaryDir : null,
      fullTranscriptPath: fileExists(this.fullTranscriptPath) ? this.fullTranscriptPath : null,
      mergedSummaryPath: fileExists(this.mergedSummaryPath) ? this.mergedSummaryPath : null,
      articlePath: fileExists(this.articlePath) ? this.articlePath : null,
      articleHtmlPath: fileExists(this.articleHtmlPath) ? this.articleHtmlPath : null,
      article2Path: fileExists(this.article2Path) ? this.article2Path : null,
      article2HtmlPath: fileExists(this.article2HtmlPath) ? this.article2HtmlPath : null,
      imageArticlePath: fileExists(this.imageArticlePath) ? this.imageArticlePath : null,
      denoiseAudioPath: fileExists(this.denoiseAudioPath) ? this.denoiseAudioPath : null,
      coverPath: fileExists(this.coverPath) ? this.coverPath : null,
      imageCoverPath: fileExists(this.imageCoverPath) ? this.imageCoverPath : null,
      htmlArticlePath: fileExists(this.htmlArticlePath) ? this.htmlArticlePath : null,
      htmlImagePath: fileExists(this.htmlImagePath) ? this.htmlImagePath : null,
      timelineDir: dirExists(this.timelineDir) ? this.timelineDir : null,
      timelinePath: fileExists(this.timelinePath) ? this.timelinePath : null,
      clipsDir: dirExists(this.clipsDir) ? this.clipsDir : null,
      clipsPath: fileExists(this.clipsPath) ? this.clipsPath : null,
      cosOutputs: this.uploadedOutputs
    };
  }

  syncState(overrides = {}) {
    const task = taskOps.get(this.taskId) || this.task;
    const previous = readJsonFile(this.statePath) || this.stateCache || {};
    const previousStepMap = new Map(
      Array.isArray(previous.steps)
        ? previous.steps.map((step) => [step.stepKey, step])
        : []
    );

    const steps = stepOps.getByTask(this.taskId).map((row) => {
      const previousStep = previousStepMap.get(row.step_key) || {};
      const runtimeMeta = this.runtimeStepMeta[row.step_key] || {};

      return {
        stepKey: row.step_key,
        stepName: row.step_name,
        status: row.status,
        attemptCount: Number(row.attempt_count) || 0,
        inputPaths: runtimeMeta.inputPaths || previousStep.inputPaths || this.getDependencies(row.step_key).map((item) => item.value).filter(Boolean),
        outputPaths: runtimeMeta.outputPaths || previousStep.outputPaths || this.getStepOutputPaths(row.step_key),
        lastError: row.error_message || null,
        startedAt: row.started_at || null,
        completedAt: row.completed_at || null
      };
    });

    const payload = {
      taskId: this.taskId,
      videoName: this.task.video_name,
      workDir: this.workDir,
      timestamp: this.timestamp,
      status: overrides.status || task.status || 'pending',
      runMode: overrides.runMode || task.run_mode || this.mode,
      lastExecutedStep: overrides.lastExecutedStep !== undefined
        ? overrides.lastExecutedStep
        : (this.lastExecutedStep || previous.lastExecutedStep || null),
      artifacts: this.buildArtifactsSnapshot(),
      steps
    };

    writeJsonFile(this.statePath, payload);
    this.stateCache = payload;
  }

  async uploadOutputToCos(localPath, stepKey) {
    if (!fileExists(localPath)) {
      return null;
    }

    try {
      const url = await uploadCos.uploadGeneratedFile(localPath, this.timestamp, this.taskId);
      if (!this.uploadedOutputs[stepKey]) {
        this.uploadedOutputs[stepKey] = [];
      }
      if (!this.uploadedOutputs[stepKey].includes(url)) {
        this.uploadedOutputs[stepKey].push(url);
      }
      return url;
    } catch (err) {
      logger.warn(`输出文件上传 COS 失败: ${err.message}`, this.taskId);
      return null;
    }
  }

  async runStepAction(stepKey) {
    switch (stepKey) {
      case 'transcode':
        this.audioPath = await transcode.transcode(this.videoPath, this.workDir, this.taskId);
        return {
          outputPath: this.audioPath,
          outputPaths: [this.audioPath]
        };
      case 'upload':
        this.cosUrl = await uploadCos.uploadAudio(this.audioPath, this.timestamp, this.taskId);
        this.uploadedOutputs.upload = [this.cosUrl];
        return {
          outputPath: this.cosUrl,
          outputPaths: [this.cosUrl]
        };
      case 'asr':
        await asr.performAsr(this.cosUrl, this.srtPath, this.taskId);
        await this.uploadOutputToCos(this.srtPath, stepKey);
        return {
          outputPath: this.srtPath,
          outputPaths: [this.srtPath]
        };
      case 'short_subtitle':
        genShortSubtitle.generateShortSubtitle(this.srtPath, this.shortSubtitlePath, this.taskId);
        await this.uploadOutputToCos(this.shortSubtitlePath, stepKey);
        return {
          outputPath: this.shortSubtitlePath,
          outputPaths: [this.shortSubtitlePath]
        };
      case 'split_srt':
        ensureDir(this.splitDir);
        ensureDir(this.mergedDir);
        splitSrt.splitSrt(this.srtPath, this.splitDir, this.taskId);
        return {
          outputPath: this.splitDir,
          outputPaths: [this.splitDir]
        };
      case 'merge_srt':
        ensureDir(this.mergedDir);
        mergeSrt.mergeSrt(this.splitDir, this.mergedDir, this.taskId);
        return {
          outputPath: this.mergedDir,
          outputPaths: [this.mergedDir]
        };
      case 'summary_parts':
        ensureDir(this.summaryDir);
        await genSummary.generateSummary(this.splitDir, this.summaryDir, this.taskId);
        return {
          outputPath: this.summaryDir,
          outputPaths: [this.summaryDir]
        };
      case 'full_transcript':
        mergeSrt.mergeAllSrt(this.splitDir, this.fullTranscriptPath, this.taskId);
        return {
          outputPath: this.fullTranscriptPath,
          outputPaths: [this.fullTranscriptPath]
        };
      case 'summary_merge':
        mergeSummary.mergeSummary(this.summaryDir, this.mergedSummaryPath, this.taskId);
        await this.uploadOutputToCos(this.mergedSummaryPath, stepKey);
        return {
          outputPath: this.mergedSummaryPath,
          outputPaths: [this.mergedSummaryPath]
        };
      case 'article':
        await genArticle.generateArticle(this.mergedSummaryPath, this.articlePath, this.taskId);
        renderHtml.renderArticleHtml(this.articlePath, this.articleHtmlPath, this.taskId);
        await this.uploadOutputToCos(this.articlePath, stepKey);
        await this.uploadOutputToCos(this.articleHtmlPath, stepKey);
        return {
          outputPath: this.articlePath,
          outputPaths: [this.articlePath, this.articleHtmlPath]
        };
      case 'article2':
        await genArticle.generateArticle2(this.mergedSummaryPath, this.article2Path, this.taskId);
        renderHtml.renderArticleHtml(this.article2Path, this.article2HtmlPath, this.taskId);
        await this.uploadOutputToCos(this.article2Path, stepKey);
        await this.uploadOutputToCos(this.article2HtmlPath, stepKey);
        return {
          outputPath: this.article2Path,
          outputPaths: [this.article2Path, this.article2HtmlPath]
        };
      case 'image_article':
        await genImageArticle.generateImageArticle(this.mergedSummaryPath, this.imageArticlePath, this.taskId);
        await this.uploadOutputToCos(this.imageArticlePath, stepKey);
        return {
          outputPath: this.imageArticlePath,
          outputPaths: [this.imageArticlePath]
        };
      case 'denoise_audio': {
        // 对原声音频做降噪（DFN→RNNoise→afftdn→无 逐级降级）；产出独立的“降噪”音频供人听
        const result = await transcode.denoiseAudioFile(this.audioPath, this.denoiseAudioPath, this.taskId);
        if (result.ok) {
          await this.uploadOutputToCos(this.denoiseAudioPath, stepKey);
          return {
            outputPath: this.denoiseAudioPath,
            outputPaths: [this.denoiseAudioPath]
          };
        }
        // 所有引擎均失败：软完成，无降噪产物（原声不受影响）
        logger.warn('音频降噪: 所有引擎均失败，本次不产出降噪音频', this.taskId);
        return { outputPath: null, outputPaths: [] };
      }
      case 'cover': {
        if (!fileExists(this.article2Path)) {
          throw new Error('缺少公众号文章2文件，无法生成配图');
        }
        await genCover.generateCoverFromArticle(this.article2Path, this.coverPath, this.taskId);
        await this.uploadOutputToCos(this.coverPath, stepKey);
        return {
          outputPath: this.coverPath,
          outputPaths: [this.coverPath]
        };
      }
      case 'image_cover': {
        if (!fileExists(this.imageArticlePath)) {
          throw new Error('缺少生图文章文件，无法生成生图文章配图');
        }
        await genCover.generateCoverFromImageArticle(this.imageArticlePath, this.imageCoverPath, this.taskId);
        await this.uploadOutputToCos(this.imageCoverPath, stepKey);
        return {
          outputPath: this.imageCoverPath,
          outputPaths: [this.imageCoverPath]
        };
      }
      case 'html_article': {
        if (!fileExists(this.article2Path)) {
          throw new Error('缺少公众号文章2文件，无法生成 HTML 长图');
        }
        await genHtmlArticle.generateHtmlArticle(this.article2Path, this.htmlArticlePath, this.taskId);
        await this.uploadOutputToCos(this.htmlArticlePath, stepKey);
        const htmlOutputs = [this.htmlArticlePath];
        // 无头浏览器把 HTML 整页截成 PNG 长图；Chromium 未装/失败不影响已产出的 HTML
        try {
          await renderLongImage.renderHtmlToImage(this.htmlArticlePath, this.htmlImagePath, this.taskId);
          await this.uploadOutputToCos(this.htmlImagePath, stepKey);
          htmlOutputs.push(this.htmlImagePath);
        } catch (err) {
          logger.warn(`HTML长图截图失败（不影响 HTML 产物，可用前端“下载长图”兜底）: ${err.message}`, this.taskId);
        }
        return {
          outputPath: this.htmlArticlePath,
          outputPaths: htmlOutputs
        };
      }
      case 'timeline_parts':
        ensureDir(this.timelineDir);
        await genTimeline.generateTimelineParts(this.mergedDir, this.timelineDir, this.taskId);
        return {
          outputPath: this.timelineDir,
          outputPaths: [this.timelineDir]
        };
      case 'timeline_merge':
        genTimeline.mergeTimeline(this.timelineDir, this.timelinePath, this.taskId);
        await this.uploadOutputToCos(this.timelinePath, stepKey);
        return {
          outputPath: this.timelinePath,
          outputPaths: [this.timelinePath]
        };
      case 'clips_parts':
        ensureDir(this.clipsDir);
        await genClips.generateClipsParts(this.mergedDir, this.clipsDir, this.taskId);
        return {
          outputPath: this.clipsDir,
          outputPaths: [this.clipsDir]
        };
      case 'clips_merge':
        genClips.mergeClips(this.clipsDir, this.clipsPath, this.taskId);
        await this.uploadOutputToCos(this.clipsPath, stepKey);
        return {
          outputPath: this.clipsPath,
          outputPaths: [this.clipsPath]
        };
      default:
        throw new Error(`未知步骤: ${stepKey}`);
    }
  }

  async executeStep(step) {
    throwIfCancelled(this.taskId);

    const row = stepOps.getByTaskKey(this.taskId, step.key);
    if (!row) {
      throw new Error(`缺少步骤记录: ${step.key}`);
    }

    // 软步骤（如音频降噪）：依赖缺失也不阻断工作流，直接软跳过
    try {
      this.validateStepDependencies(step.key);
    } catch (err) {
      if (step.soft) {
        logger.warn(`软步骤「${step.name}」依赖缺失，已跳过: ${err.message}`, this.taskId);
        stepOps.complete(row.id, null);
        this.lastExecutedStep = step.key;
        this.syncState({ status: 'processing', runMode: this.mode, lastExecutedStep: step.key });
        return { outputPath: null, outputPaths: [], softFailed: true };
      }
      throw err;
    }

    const inputPaths = this.getDependencies(step.key)
      .map((item) => item.value)
      .filter(Boolean);

    this.runtimeStepMeta[step.key] = {
      inputPaths,
      outputPaths: this.getStepOutputPaths(step.key)
    };

    logger.step(step.name, 'start', this.taskId);
    stepOps.start(row.id);
    taskOps.update(this.taskId, {
      status: 'processing',
      current_step: step.name,
      error_message: null,
      run_mode: this.mode,
      progress: calculateProgress(this.taskId)
    });
    this.lastExecutedStep = step.key;
    this.syncState({
      status: 'processing',
      runMode: this.mode,
      lastExecutedStep: step.key
    });

    try {
      const result = await this.runStepAction(step.key);
      this.runtimeStepMeta[step.key].outputPaths = result.outputPaths || this.getStepOutputPaths(step.key);
      stepOps.complete(row.id, result.outputPath || null);
      taskOps.update(this.taskId, {
        current_step: step.name,
        progress: calculateProgress(this.taskId)
      });
      this.syncState({
        status: 'processing',
        runMode: this.mode,
        lastExecutedStep: step.key
      });
      logger.step(step.name, 'complete', this.taskId);
      return result;
    } catch (err) {
      // 取消不是"失败"，软步骤也不能把它吞掉，否则取消拦不住整条流水线
      if (isCancellation(err)) {
        stepOps.fail(row.id, err.message);
        logger.step(step.name, 'fail', this.taskId);
        throw err;
      }
      // 软步骤失败只告警，不把整个工作流判失败，也不 reject 到并行组
      if (step.soft) {
        logger.warn(`软步骤「${step.name}」失败，已忽略（不阻断工作流）: ${err.message}`, this.taskId);
        stepOps.complete(row.id, null);
        taskOps.update(this.taskId, {
          current_step: step.name,
          progress: calculateProgress(this.taskId)
        });
        this.runtimeStepMeta[step.key].outputPaths = [];
        this.syncState({
          status: 'processing',
          runMode: this.mode,
          lastExecutedStep: step.key
        });
        logger.step(step.name, 'complete', this.taskId);
        return { outputPath: null, outputPaths: [], softFailed: true };
      }
      stepOps.fail(row.id, err.message);
      taskOps.update(this.taskId, {
        status: 'failed',
        current_step: step.name,
        error_message: err.message,
        progress: calculateProgress(this.taskId)
      });
      this.runtimeStepMeta[step.key].outputPaths = this.getStepOutputPaths(step.key);
      this.syncState({
        status: 'failed',
        runMode: this.mode,
        lastExecutedStep: step.key
      });
      logger.step(step.name, 'fail', this.taskId);
      throw err;
    }
  }

  completeSkippedStep(step) {
    const row = stepOps.getByTaskKey(this.taskId, step.key);
    if (row) {
      stepOps.complete(row.id, null);
      taskOps.update(this.taskId, {
        current_step: step.name,
        progress: calculateProgress(this.taskId)
      });
    }
    logger.info(`跳过步骤: ${step.name}`, this.taskId);
    this.lastExecutedStep = step.key;
    this.syncState({ status: 'processing', runMode: this.mode, lastExecutedStep: step.key });
  }

  getParallelStepsFrom(stepKey, endIndex) {
    const group = PARALLEL_STEP_GROUP_MAP.get(stepKey);
    if (!group) return [];

    return group
      .map((key) => getStepByKey(key))
      .filter((step) => step && step.order >= getStepIndex(stepKey) && step.order <= endIndex);
  }

  // 音频降噪只依赖原声，转码完成后即可在后台并行执行，贯穿整个后续流程。
  // 幂等：仅在原声就绪、步骤在范围内、未跳过、未完成时启动一次。
  maybeStartDenoiseBackground(startIndex, endIndex) {
    if (this.denoiseBgPromise) return;

    // 上一轮 run 甩在后台的降噪还没跑完：认领它，别再起第二个
    const inflight = denoiseBackgroundTasks.get(this.taskId);
    if (inflight) {
      this.denoiseBgPromise = inflight;
      logger.info('音频降噪: 沿用上一轮的后台任务（仍在进行中）', this.taskId);
      return;
    }

    const step = getStepByKey('denoise_audio');
    if (!step) return;
    if (step.order < startIndex || step.order > endIndex) return;
    if (this.skipSteps.has('denoise_audio')) return;
    if (!fileExists(this.audioPath)) return;
    const row = stepOps.getByTaskKey(this.taskId, 'denoise_audio');
    if (row && row.status === 'completed') return;
    logger.info('音频降噪: 已在后台并行启动（与后续步骤同时进行）', this.taskId);
    // executeStep 对软步骤内部已吞掉异常；这里再兜一层，保证后台任务永不抛出
    const promise = this.executeStep(step)
      .catch((err) => {
        logger.warn(`音频降噪后台任务异常: ${err.message}`, this.taskId);
        return null;
      })
      .then((result) => {
        // 只摘掉自己这份，避免误删后续 run 新起的任务
        if (denoiseBackgroundTasks.get(this.taskId) === promise) {
          denoiseBackgroundTasks.delete(this.taskId);
        }
        return result;
      });

    denoiseBackgroundTasks.set(this.taskId, promise);
    this.denoiseBgPromise = promise;
  }

  async executeParallelSteps(steps) {
    const executable = [];

    for (const step of steps) {
      if (this.skipSteps.has(step.key)) {
        this.completeSkippedStep(step);
      } else {
        executable.push(step);
      }
    }

    if (executable.length === 0) return;

    const results = await Promise.allSettled(executable.map((step) => this.executeStep(step)));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      throw failed.reason;
    }
  }

  async run() {
    // 清掉上一轮遗留的取消标记，否则重试会被立刻掐断
    clearCancel(this.taskId);
    await this.init();

    const { startIndex, endIndex } = this.resolveRange();
    this.validateAiBindings(startIndex, endIndex);
    this.invalidateFrom(startIndex);

    taskOps.update(this.taskId, {
      status: 'processing',
      run_mode: this.mode,
      current_step: null,
      progress: calculateProgress(this.taskId),
      error_message: null
    });
    this.syncState({
      status: 'processing',
      runMode: this.mode,
      lastExecutedStep: this.lastExecutedStep
    });

    logger.info(`开始工作流 (${this.mode})`, this.taskId);

    try {
      for (let index = startIndex; index <= endIndex; index += 1) {
        throwIfCancelled(this.taskId);

        // 原声一就绪就把降噪甩到后台并行跑（不阻塞后续步骤）
        this.maybeStartDenoiseBackground(startIndex, endIndex);

        const currentStep = WORKFLOW_STEPS[index];
        const parallelSteps = this.getParallelStepsFrom(currentStep.key, endIndex);
        if (parallelSteps.length > 0 && parallelSteps[0].key === currentStep.key) {
          await this.executeParallelSteps(parallelSteps);
          index = parallelSteps[parallelSteps.length - 1].order;
          continue;
        }

        if (this.skipSteps.has(currentStep.key)) {
          this.completeSkippedStep(currentStep);
          continue;
        }

        // 降噪已在后台并行执行，主循环不再顺序跑它
        if (currentStep.key === 'denoise_audio') continue;

        await this.executeStep(currentStep);
      }

      // 收尾前等待后台降噪跑完（若还没结束）
      if (this.denoiseBgPromise) {
        logger.info('等待后台音频降噪完成...', this.taskId);
        await this.denoiseBgPromise;
      }

      const finalStatus = endIndex < WORKFLOW_STEPS.length - 1 || this.mode === 'step_only'
        ? 'partial'
        : 'completed';

      taskOps.update(this.taskId, {
        status: finalStatus,
        current_step: getStepByKey(WORKFLOW_STEPS[endIndex].key).name,
        progress: finalStatus === 'completed' ? 100 : calculateProgress(this.taskId),
        error_message: null,
        run_mode: this.mode
      });

      this.syncState({
        status: finalStatus,
        runMode: this.mode,
        lastExecutedStep: WORKFLOW_STEPS[endIndex].key
      });

      logger.success(`工作流${finalStatus === 'completed' ? '完成' : '部分完成'}`, this.taskId);

      return {
        success: true,
        status: finalStatus,
        workDir: this.workDir,
        outputs: this.buildArtifactsSnapshot()
      };
    } catch (err) {
      // 这里不等后台降噪：等它就意味着任务一直停在 processing，
      // 用户没法立刻重试刚失败的步骤。降噪自己在后台跑完，下一轮 run 会认领它
      if (this.denoiseBgPromise) {
        logger.info('音频降噪仍在后台继续，不阻塞本次收尾', this.taskId);
      }

      if (isCancellation(err)) {
        logger.warn(`工作流已取消: ${err.message}`, this.taskId);
        this.syncState({ status: 'failed', runMode: this.mode });
        return {
          success: false,
          status: 'cancelled',
          error: err.message,
          workDir: this.workDir
        };
      }

      logger.error(`工作流失败: ${err.message}`, this.taskId);
      return {
        success: false,
        status: 'failed',
        error: err.message,
        workDir: this.workDir
      };
    } finally {
      clearCancel(this.taskId);
    }
  }
}

async function runWorkflow(taskId, videoPath, options = {}) {
  await ensureDbInit();
  const task = taskOps.get(taskId) || {
    id: taskId,
    video_path: videoPath,
    video_name: path.basename(videoPath),
    work_dir: path.dirname(videoPath),
    state_path: path.join(path.dirname(videoPath), 'workflow-state.json'),
    status: 'pending'
  };

  const workflow = new Workflow(task, options);
  return workflow.run();
}

async function ensureWorkflowState(task) {
  await ensureDbInit();
  const workflow = new Workflow(task, {
    mode: task.run_mode || 'full'
  });
  await workflow.init();
  return workflow.statePath;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('Usage: node workflow.js <media_path> [task_id]');
    process.exit(1);
  }

  const videoPath = args[0];
  const taskId = args[1] || uuidv4();

  (async () => {
    try {
      await ensureDbInit();
      taskOps.create(taskId, path.basename(videoPath), videoPath, {
        workDir: path.dirname(videoPath),
        statePath: path.join(path.dirname(videoPath), 'workflow-state.json')
      });
      const result = await runWorkflow(taskId, videoPath, { mode: 'full' });
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.success ? 0 : 1);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
  })();
}

module.exports = {
  Workflow,
  WORKFLOW_STEPS,
  getStepByKey,
  getStepIndex,
  findResumeStepKey,
  Workflow,
  ensureWorkflowState,
  runWorkflow,
  toAbsoluteFolderName
};
