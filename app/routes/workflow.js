/**
 * Workflow task routes.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const config = require('../../config');
const { initDatabase, taskOps, stepOps } = require('../database');
const {
  ensureWorkflowState,
  findResumeStepKey,
  getStepByKey,
  runWorkflow
} = require('../../script/workflow');
const logger = require('../../utils/logger');
const logBus = require('../../utils/logBus');
const { ensureDir, generateTimestampDir } = require('../../utils/helpers');
const { sendError } = require('../../utils/httpErrors');
const { requestCancel } = require('../../utils/cancellation');

const router = express.Router();

let dbInitialized = false;
const runningWorkflows = new Map();

async function ensureDbInit() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

function isStepInvalidated(step) {
  return step.status === 'pending'
    && !step.output_path
    && !step.started_at
    && !step.completed_at
    && (Number(step.attempt_count) || 0) > 0;
}

function serializeTask(task) {
  return {
    id: task.id,
    videoName: task.video_name,
    videoPath: task.video_path,
    workDir: task.work_dir,
    statePath: task.state_path,
    runMode: task.run_mode || 'full',
    status: task.status,
    currentStep: task.current_step,
    progress: task.progress,
    errorMessage: task.error_message,
    createdAt: task.created_at,
    updatedAt: task.updated_at
  };
}

function serializeSteps(task, steps) {
  const busy = task.status === 'processing';
  return steps.map((step) => {
    const definition = getStepByKey(step.step_key);
    return {
      id: step.id,
      stepKey: step.step_key,
      name: step.step_name || definition?.name || step.step_key,
      order: step.step_order,
      status: step.status,
      outputPath: step.output_path,
      errorMessage: step.error_message,
      attemptCount: Number(step.attempt_count) || 0,
      startedAt: step.started_at,
      completedAt: step.completed_at,
      canResumeFromHere: !busy,
      canRunStepOnly: !busy,
      isInvalidated: isStepInvalidated(step)
    };
  });
}

function inferBranchStartStep(task, requestedStepKey = '') {
  const explicit = String(requestedStepKey || '').trim();
  if (explicit) {
    if (!getStepByKey(explicit)) {
      throw new Error(`无效的分支起点: ${explicit}`);
    }
    return explicit;
  }

  if (['failed', 'partial'].includes(task.status)) {
    return findResumeStepKey(task.id);
  }

  const steps = stepOps.getByTask(task.id);
  const byName = steps.find((step) => step.step_name === task.current_step);
  if (byName?.step_key) {
    return byName.step_key;
  }

  const lastCompleted = [...steps].reverse().find((step) => step.status === 'completed');
  if (lastCompleted?.step_key) {
    return lastCompleted.step_key;
  }

  return 'transcode';
}

function copyWorkDirForBranch(task) {
  const sourceWorkDir = String(task.work_dir || '').trim();
  if (!sourceWorkDir) {
    throw new Error('原任务缺少工作目录，无法创建分支');
  }

  if (!fs.existsSync(sourceWorkDir) || !fs.statSync(sourceWorkDir).isDirectory()) {
    throw new Error('原任务工作目录不存在，无法创建分支');
  }

  let targetWorkDir = '';
  for (let i = 0; i < 5; i += 1) {
    const suffix = i === 0 ? '' : `_${i + 1}`;
    targetWorkDir = path.join(config.server.uploadDir, `${generateTimestampDir()}${suffix}`);
    if (!fs.existsSync(targetWorkDir)) break;
  }

  ensureDir(path.dirname(targetWorkDir));
  fs.cpSync(sourceWorkDir, targetWorkDir, { recursive: true, errorOnExist: true });

  const copiedStatePath = path.join(targetWorkDir, 'workflow-state.json');
  if (fs.existsSync(copiedStatePath)) {
    fs.rmSync(copiedStatePath, { force: true });
  }

  const relativeVideoPath = path.relative(sourceWorkDir, task.video_path || '');
  const videoInsideWorkDir = relativeVideoPath && !relativeVideoPath.startsWith('..');
  const branchVideoPath = videoInsideWorkDir
    ? path.join(targetWorkDir, relativeVideoPath)
    : path.join(targetWorkDir, path.basename(task.video_path || task.video_name || 'media'));

  if (!videoInsideWorkDir && task.video_path && fs.existsSync(task.video_path)) {
    fs.copyFileSync(task.video_path, branchVideoPath);
  }

  return {
    workDir: targetWorkDir,
    statePath: path.join(targetWorkDir, 'workflow-state.json'),
    videoPath: branchVideoPath
  };
}

async function launchWorkflow(task, options) {
  if (runningWorkflows.has(task.id)) {
    throw new Error('\u4efb\u52a1\u6b63\u5728\u5904\u7406\u4e2d');
  }

  taskOps.update(task.id, {
    status: 'processing',
    run_mode: options.mode || 'full',
    error_message: null
  });

  const workflowPromise = runWorkflow(task.id, task.video_path, options);
  runningWorkflows.set(task.id, workflowPromise);

  workflowPromise
    .then((result) => {
      runningWorkflows.delete(task.id);
      if (result.success) {
        logger.success(`\u5de5\u4f5c\u6d41\u6267\u884c\u5b8c\u6210 (${result.status})`, task.id);
      } else {
        logger.error(`\u5de5\u4f5c\u6d41\u6267\u884c\u5931\u8d25: ${result.error}`, task.id);
        taskOps.update(task.id, { status: 'failed', error_message: result.error || '\u672a\u77e5\u9519\u8bef' });
      }
    })
    .catch((err) => {
      runningWorkflows.delete(task.id);
      logger.error(`\u5de5\u4f5c\u6d41\u5f02\u5e38: ${err.message}`, task.id);
      taskOps.update(task.id, { status: 'failed', error_message: err.message });
    });
}

router.post('/tasks/:id/start', async (req, res) => {
  try {
    await ensureDbInit();

    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (task.status === 'processing' || runningWorkflows.has(task.id)) {
      return res.status(400).json({ error: '\u4efb\u52a1\u6b63\u5728\u5904\u7406\u4e2d' });
    }

    if (!['pending', 'partial'].includes(task.status)) {
      return res.status(400).json({ error: '\u53ea\u80fd\u542f\u52a8\u7b49\u5f85\u4e2d\u6216\u90e8\u5206\u5b8c\u6210\u7684\u4efb\u52a1' });
    }

    const mode = task.status === 'partial' ? 'resume' : 'full';
    const startFromStep = task.status === 'partial' ? findResumeStepKey(task.id) : undefined;
    const skipSteps = Array.isArray(req.body?.skipSteps) ? req.body.skipSteps : [];
    await launchWorkflow(task, {
      mode,
      startFromStep,
      skipSteps
    });

    res.json({
      success: true,
      message: mode === 'full' ? '\u5de5\u4f5c\u6d41\u5df2\u542f\u52a8' : '\u4efb\u52a1\u5df2\u7ee7\u7eed',
      taskId: task.id
    });
  } catch (err) {
    sendError(res, err, { context: '\u542f\u52a8\u5de5\u4f5c\u6d41\u5931\u8d25' });
  }
});

router.post('/tasks/:id/execute', async (req, res) => {
  try {
    await ensureDbInit();

    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (task.status === 'processing' || runningWorkflows.has(task.id)) {
      return res.status(400).json({ error: '\u4efb\u52a1\u6b63\u5728\u5904\u7406\u4e2d' });
    }

    const mode = String(req.body?.mode || 'resume');
    const startFromStep = req.body?.startFromStep;
    const endAtStep = req.body?.endAtStep ?? null;
    const forceSteps = Array.isArray(req.body?.forceSteps) ? req.body.forceSteps : [];
    const skipSteps = Array.isArray(req.body?.skipSteps) ? req.body.skipSteps : [];

    if (!['full', 'resume', 'step_only'].includes(mode)) {
      return res.status(400).json({ error: '\u4e0d\u652f\u6301\u7684 mode' });
    }

    if (mode !== 'full' && !startFromStep) {
      return res.status(400).json({ error: '\u7f3a\u5c11 startFromStep' });
    }

    await launchWorkflow(task, {
      mode,
      startFromStep,
      endAtStep,
      forceSteps,
      skipSteps
    });

    res.json({
      success: true,
      message: '\u6267\u884c\u8bf7\u6c42\u5df2\u63d0\u4ea4',
      taskId: task.id
    });
  } catch (err) {
    sendError(res, err, { context: '\u6267\u884c\u4efb\u52a1\u5931\u8d25', status: 400 });
  }
});

router.get('/tasks/:id/status', async (req, res) => {
  try {
    await ensureDbInit();

    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (task.state_path && task.work_dir) {
      await ensureWorkflowState(task);
    }

    const steps = stepOps.getByTask(task.id);
    res.json({
      success: true,
      task: serializeTask(task),
      steps: serializeSteps(task, steps)
    });
  } catch (err) {
    sendError(res, err, { context: '\u67e5\u8be2\u4efb\u52a1\u72b6\u6001\u5931\u8d25' });
  }
});

router.post('/tasks/:id/cancel', async (req, res) => {
  try {
    await ensureDbInit();

    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (task.status !== 'processing') {
      return res.status(400).json({ error: '\u53ea\u80fd\u53d6\u6d88\u5904\u7406\u4e2d\u7684\u4efb\u52a1' });
    }

    // \u5148\u6253\u53d6\u6d88\u6807\u8bb0\uff0c\u6b63\u5728\u8dd1\u7684\u957f\u5faa\u73af\uff08\u5982 ASR \u8f6e\u8be2\uff09\u4f1a\u5728\u4e0b\u4e00\u4e2a\u68c0\u67e5\u70b9\u9000\u51fa\uff1b
    // \u53ea\u6539\u6570\u636e\u5e93\u72b6\u6001\u7684\u8bdd\uff0c\u8fdb\u7a0b\u91cc\u7684\u5faa\u73af\u4f1a\u4e00\u76f4\u8f6c\u4e0b\u53bb\u53d8\u6210\u50f5\u5c38\u4efb\u52a1
    requestCancel(task.id);

    taskOps.update(task.id, {
      status: 'failed',
      error_message: '\u7528\u6237\u53d6\u6d88'
    });

    logger.info(`\u4efb\u52a1\u5df2\u53d6\u6d88 ${task.id}`);
    res.json({
      success: true,
      message: '\u4efb\u52a1\u5df2\u53d6\u6d88'
    });
  } catch (err) {
    sendError(res, err, { context: '\u53d6\u6d88\u4efb\u52a1\u5931\u8d25' });
  }
});

router.post('/tasks/:id/retry', async (req, res) => {
  try {
    await ensureDbInit();

    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (task.status === 'processing' || runningWorkflows.has(task.id)) {
      return res.status(400).json({ error: '\u4efb\u52a1\u6b63\u5728\u5904\u7406\u4e2d' });
    }

    if (!['failed', 'partial'].includes(task.status)) {
      return res.status(400).json({ error: '\u53ea\u80fd\u91cd\u8bd5\u5931\u8d25\u6216\u90e8\u5206\u5b8c\u6210\u7684\u4efb\u52a1' });
    }

    const startFromStep = findResumeStepKey(task.id);
    await launchWorkflow(task, {
      mode: 'resume',
      startFromStep
    });

    res.json({
      success: true,
      message: '\u4efb\u52a1\u5df2\u91cd\u65b0\u542f\u52a8',
      taskId: task.id,
      startFromStep
    });
  } catch (err) {
    sendError(res, err, { context: '\u91cd\u8bd5\u4efb\u52a1\u5931\u8d25', status: 400 });
  }
});

router.post('/tasks/:id/branch', async (req, res) => {
  try {
    await ensureDbInit();

    const sourceTask = taskOps.get(req.params.id);
    if (!sourceTask) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    if (sourceTask.status === 'processing' || runningWorkflows.has(sourceTask.id)) {
      return res.status(400).json({ error: '\u8bf7\u5728\u539f\u4efb\u52a1\u975e\u8fd0\u884c\u72b6\u6001\u4e0b\u518d\u521b\u5efa\u5206\u652f' });
    }

    const startFromStep = inferBranchStartStep(sourceTask, req.body?.startFromStep);
    const copied = copyWorkDirForBranch(sourceTask);
    const branchTaskId = uuidv4();

    taskOps.create(branchTaskId, sourceTask.video_name, copied.videoPath, {
      workDir: copied.workDir,
      statePath: copied.statePath,
      runMode: 'resume'
    });

    const branchTask = taskOps.get(branchTaskId);
    await launchWorkflow(branchTask, {
      mode: 'resume',
      startFromStep
    });

    logger.info(`\u5df2\u4ece ${sourceTask.id} \u521b\u5efa\u5206\u652f\u4efb\u52a1 ${branchTaskId} (${startFromStep})`, branchTaskId);

    res.json({
      success: true,
      message: '\u5206\u652f\u4efb\u52a1\u5df2\u542f\u52a8',
      taskId: branchTaskId,
      startFromStep
    });
  } catch (err) {
    sendError(res, err, { context: '\u521b\u5efa\u5206\u652f\u4efb\u52a1\u5931\u8d25', status: 400 });
  }
});

router.get('/tasks/:id/logs', async (req, res) => {
  try {
    await ensureDbInit();
    const task = taskOps.get(req.params.id);
    if (!task) {
      return res.status(404).json({ error: '\u4efb\u52a1\u4e0d\u5b58\u5728' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const send = (data) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const unsubscribe = logBus.subscribe(req.params.id, send);

    req.on('close', () => {
      unsubscribe();
    });
  } catch (err) {
    logger.error(`SSE\u8fde\u63a5\u5931\u8d25: ${err.message}`);
    res.status(500).end();
  }
});

module.exports = router;
