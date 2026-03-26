/**
 * Workflow task routes.
 */

const express = require('express');
const { initDatabase, taskOps, stepOps } = require('../database');
const {
  ensureWorkflowState,
  findResumeStepKey,
  getStepByKey,
  runWorkflow
} = require('../../script/workflow');
const logger = require('../../utils/logger');
const logBus = require('../../utils/logBus');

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
      }
    })
    .catch((err) => {
      runningWorkflows.delete(task.id);
      logger.error(`\u5de5\u4f5c\u6d41\u5f02\u5e38: ${err.message}`, task.id);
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
    logger.error(`\u542f\u52a8\u5de5\u4f5c\u6d41\u5931\u8d25: ${err.message}`);
    res.status(500).json({ error: err.message });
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
    logger.error(`\u6267\u884c\u4efb\u52a1\u5931\u8d25: ${err.message}`);
    res.status(400).json({ error: err.message });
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
    logger.error(`\u67e5\u8be2\u4efb\u52a1\u72b6\u6001\u5931\u8d25: ${err.message}`);
    res.status(500).json({ error: err.message });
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
    logger.error(`\u53d6\u6d88\u4efb\u52a1\u5931\u8d25: ${err.message}`);
    res.status(500).json({ error: err.message });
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
    logger.error(`\u91cd\u8bd5\u4efb\u52a1\u5931\u8d25: ${err.message}`);
    res.status(400).json({ error: err.message });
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
    res.setHeader('Access-Control-Allow-Origin', '*');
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
