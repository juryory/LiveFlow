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

let dbInitialized = false;

const WORKFLOW_STEPS = [
  { key: 'transcode', order: 0, name: '\u8f6c\u7801' },
  { key: 'upload', order: 1, name: '\u4e0a\u4f20COS' },
  { key: 'asr', order: 2, name: 'ASR\u8bc6\u522b' },
  { key: 'split_srt', order: 3, name: '\u62c6\u5206\u5b57\u5e55' },
  { key: 'merge_srt', order: 4, name: '\u5408\u5e76\u5b57\u5e55' },
  { key: 'summary_parts', order: 5, name: '\u5206\u6bb5\u603b\u7ed3', taskKey: 'summary' },
  { key: 'full_transcript', order: 6, name: '\u751f\u6210\u5b8c\u6574\u5b57\u5e55' },
  { key: 'summary_merge', order: 7, name: '\u5408\u5e76\u603b\u7ed3' },
  { key: 'timeline', order: 8, name: '\u751f\u6210\u65f6\u95f4\u8f74', taskKey: 'timeline' },
  { key: 'clips', order: 9, name: '\u77ed\u89c6\u9891\u6253\u70b9', taskKey: 'clips' },
  { key: 'article', order: 10, name: '\u751f\u6210\u516c\u4f17\u53f7\u6587\u7ae01', taskKey: 'article' },
  { key: 'article2', order: 11, name: '\u751f\u6210\u516c\u4f17\u53f7\u6587\u7ae02', taskKey: 'article2' },
  { key: 'image_article', order: 12, name: '\u751f\u6210\u751f\u56fe\u6587\u7ae0', taskKey: 'imageArticle' },
  { key: 'cover', order: 13, name: '\u751f\u6210\u914d\u56fe', taskKey: 'cover' }
];

const STEP_KEY_MAP = new Map(WORKFLOW_STEPS.map((step) => [step.key, step]));
const PARALLEL_STEP_GROUPS = [
  ['merge_srt', 'summary_parts', 'full_transcript'],
  ['summary_merge', 'timeline', 'clips'],
  ['article', 'article2', 'image_article']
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
    this.splitDir = path.join(this.workDir, '\u62c6\u5206\u5b57\u5e55');
    this.mergedDir = path.join(this.splitDir, '\u5408\u5e76\u5b57\u5e55');
    this.summaryDir = path.join(this.workDir, '\u5206\u6bb5\u603b\u7ed3');
    this.fullTranscriptPath = path.join(this.splitDir, '__\u5b8c\u6574\u5b57\u5e55.txt');
    this.mergedSummaryPath = path.join(this.workDir, `${this.videoName}-\u5206\u6bb5\u603b\u7ed3.md`);
    this.articlePath = path.join(this.workDir, `${this.videoName}-\u516c\u4f17\u53f7\u6587\u7ae01.md`);
    this.articleHtmlPath = path.join(this.workDir, `${this.videoName}-\u516c\u4f17\u53f7\u6587\u7ae01.html`);
    this.article2Path = path.join(this.workDir, `${this.videoName}-\u516c\u4f17\u53f7\u6587\u7ae02.md`);
    this.article2HtmlPath = path.join(this.workDir, `${this.videoName}-\u516c\u4f17\u53f7\u6587\u7ae02.html`);
    this.imageArticlePath = path.join(this.workDir, `${this.videoName}-\u751f\u56fe\u6587\u7ae0.md`);
    this.coverPath = path.join(this.workDir, `${this.videoName}-\u516c\u4f17\u53f7\u914d\u56fe.jpg`);
    this.timelinePath = path.join(this.workDir, `${this.videoName}-\u65f6\u95f4\u8f74.md`);
    this.clipsPath = path.join(this.workDir, `${this.videoName}-\u77ed\u89c6\u9891\u6253\u70b9.md`);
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

    if (dirExists(rows.get('split_srt')?.output_path)) {
      this.splitDir = rows.get('split_srt').output_path;
      this.mergedDir = path.join(this.splitDir, '\u5408\u5e76\u5b57\u5e55');
      this.fullTranscriptPath = artifactState.fullTranscriptPath || path.join(this.splitDir, '__\u5b8c\u6574\u5b57\u5e55.txt');
    } else if (dirExists(artifactState.splitDir)) {
      this.splitDir = artifactState.splitDir;
      this.mergedDir = artifactState.mergedDir || path.join(this.splitDir, '\u5408\u5e76\u5b57\u5e55');
      this.fullTranscriptPath = artifactState.fullTranscriptPath || path.join(this.splitDir, '__\u5b8c\u6574\u5b57\u5e55.txt');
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

    if (fileExists(rows.get('cover')?.output_path)) {
      this.coverPath = rows.get('cover').output_path;
    } else if (fileExists(artifactState.coverPath)) {
      this.coverPath = artifactState.coverPath;
    }

    if (fileExists(rows.get('timeline')?.output_path)) {
      this.timelinePath = rows.get('timeline').output_path;
    } else if (fileExists(artifactState.timelinePath)) {
      this.timelinePath = artifactState.timelinePath;
    }

    if (fileExists(rows.get('clips')?.output_path)) {
      this.clipsPath = rows.get('clips').output_path;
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
      throw new Error('\u7f3a\u5c11\u6709\u6548\u7684 startFromStep');
    }

    if (this.mode === 'step_only') {
      if (this.endAtStep && this.endAtStep !== this.startFromStep) {
        throw new Error('step_only \u6a21\u5f0f\u8981\u6c42 startFromStep \u4e0e endAtStep \u76f8\u540c');
      }

      return {
        startIndex,
        endIndex: startIndex
      };
    }

    const endIndex = this.endAtStep ? getStepIndex(this.endAtStep) : WORKFLOW_STEPS.length - 1;
    if (endIndex < startIndex) {
      throw new Error('endAtStep \u4e0d\u80fd\u65e9\u4e8e startFromStep');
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
      throw new Error(`\u6a21\u578b\u914d\u7f6e\u4e0d\u5b8c\u6574: ${errors.join('\uff1b')}`);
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
        return [this.audioPath];
      case 'upload':
        return [];
      case 'asr':
        return [this.srtPath];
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
      case 'cover':
        return [this.coverPath];
      case 'timeline':
        return [this.timelinePath];
      case 'clips':
        return [this.clipsPath];
      default:
        return [];
    }
  }

  invalidateFrom(startIndex) {
    const stepKeys = Array.from(this.buildInvalidationSet(startIndex));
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
        return [{ label: '\u5a92\u4f53\u6587\u4ef6', type: 'file', value: this.videoPath }];
      case 'upload':
        return [{ label: '\u97f3\u9891\u6587\u4ef6', type: 'file', value: this.audioPath }];
      case 'asr':
        return [{ label: 'COS \u97f3\u9891\u5730\u5740', type: 'value', value: this.cosUrl }];
      case 'split_srt':
        return [{ label: '\u5b57\u5e55\u6587\u4ef6', type: 'file', value: this.srtPath }];
      case 'merge_srt':
        return [
          { label: '\u62c6\u5206\u5b57\u5e55\u76ee\u5f55', type: 'dir', value: this.splitDir },
          { label: 'metadata.json', type: 'file', value: path.join(this.splitDir, 'metadata.json') }
        ];
      case 'summary_parts':
        return [{ label: '\u62c6\u5206\u5b57\u5e55\u76ee\u5f55', type: 'dir', value: this.splitDir }];
      case 'full_transcript':
        return [
          { label: '\u62c6\u5206\u5b57\u5e55\u76ee\u5f55', type: 'dir', value: this.splitDir },
          { label: 'metadata.json', type: 'file', value: path.join(this.splitDir, 'metadata.json') }
        ];
      case 'summary_merge':
        return [{ label: '\u5206\u6bb5\u603b\u7ed3\u76ee\u5f55', type: 'dir', value: this.summaryDir }];
      case 'article':
      case 'article2':
      case 'image_article':
        return [{ label: '\u5408\u5e76\u603b\u7ed3\u6587\u4ef6', type: 'file', value: this.mergedSummaryPath }];
      case 'cover':
        return [{ label: '\u516c\u4f17\u53f7\u6587\u7ae02', type: 'file', value: this.article2Path }];
      case 'timeline':
      case 'clips':
        return [{ label: '\u5b8c\u6574\u5b57\u5e55', type: 'file', value: this.fullTranscriptPath }];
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
      case 'cover':
        return [this.coverPath];
      case 'timeline':
        return [this.timelinePath, this.fullTranscriptPath].filter(Boolean);
      case 'clips':
        return [this.clipsPath, this.fullTranscriptPath].filter(Boolean);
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
      throw new Error(`\u7f3a\u5c11\u4f9d\u8d56\u8f93\u5165\uff0c\u65e0\u6cd5\u6267\u884c ${getStepByKey(stepKey).name}: ${missing.join('\uff1b')}`);
    }
  }

  buildArtifactsSnapshot() {
    return {
      videoPath: this.videoPath,
      audioPath: fileExists(this.audioPath) ? this.audioPath : null,
      cosUrl: this.cosUrl || null,
      srtPath: fileExists(this.srtPath) ? this.srtPath : null,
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
      coverPath: fileExists(this.coverPath) ? this.coverPath : null,
      timelinePath: fileExists(this.timelinePath) ? this.timelinePath : null,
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
      logger.warn(`\u8f93\u51fa\u6587\u4ef6\u4e0a\u4f20 COS \u5931\u8d25: ${err.message}`, this.taskId);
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
      case 'cover': {
        if (!fileExists(this.article2Path)) {
          throw new Error('\u7f3a\u5c11\u516c\u4f17\u53f7\u6587\u7ae02\u6587\u4ef6\uff0c\u65e0\u6cd5\u751f\u6210\u914d\u56fe');
        }
        await genCover.generateCoverFromArticle(this.article2Path, this.coverPath, this.taskId);
        await this.uploadOutputToCos(this.coverPath, stepKey);
        return {
          outputPath: this.coverPath,
          outputPaths: [this.coverPath]
        };
      }
      case 'timeline':
        await genTimeline.generateTimeline(this.fullTranscriptPath, this.timelinePath, this.taskId);
        await this.uploadOutputToCos(this.timelinePath, stepKey);
        return {
          outputPath: this.timelinePath,
          outputPaths: [this.timelinePath, this.fullTranscriptPath]
        };
      case 'clips':
        await genClips.generateClips(this.fullTranscriptPath, this.clipsPath, this.taskId);
        await this.uploadOutputToCos(this.clipsPath, stepKey);
        return {
          outputPath: this.clipsPath,
          outputPaths: [this.clipsPath, this.fullTranscriptPath]
        };
      default:
        throw new Error(`\u672a\u77e5\u6b65\u9aa4: ${stepKey}`);
    }
  }

  async executeStep(step) {
    const row = stepOps.getByTaskKey(this.taskId, step.key);
    if (!row) {
      throw new Error(`\u7f3a\u5c11\u6b65\u9aa4\u8bb0\u5f55: ${step.key}`);
    }

    this.validateStepDependencies(step.key);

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

    logger.info(`\u5f00\u59cb\u5de5\u4f5c\u6d41 (${this.mode})`, this.taskId);

    try {
      for (let index = startIndex; index <= endIndex; index += 1) {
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

        await this.executeStep(currentStep);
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

      logger.success(`\u5de5\u4f5c\u6d41${finalStatus === 'completed' ? '\u5b8c\u6210' : '\u90e8\u5206\u5b8c\u6210'}`, this.taskId);

      return {
        success: true,
        status: finalStatus,
        workDir: this.workDir,
        outputs: this.buildArtifactsSnapshot()
      };
    } catch (err) {
      logger.error(`\u5de5\u4f5c\u6d41\u5931\u8d25: ${err.message}`, this.taskId);
      return {
        success: false,
        status: 'failed',
        error: err.message,
        workDir: this.workDir
      };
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
  ensureWorkflowState,
  runWorkflow,
  toAbsoluteFolderName
};
