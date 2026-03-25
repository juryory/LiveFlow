/**
 * 工作流路由
 */

const express = require('express');
const { taskOps, stepOps, initDatabase } = require('../database');
const { runWorkflow } = require('../../script/workflow');
const logger = require('../../utils/logger');

const router = express.Router();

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

// 存储运行中的工作流
const runningWorkflows = new Map();

/**
 * POST /api/tasks/:id/start
 * 启动工作流
 */
router.post('/tasks/:id/start', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    if (task.status === 'processing') {
      return res.status(400).json({ error: '任务正在处理中' });
    }

    if (task.status === 'completed') {
      return res.status(400).json({ error: '任务已完成，请创建新任务' });
    }

    // 更新状态
    taskOps.update(id, { status: 'processing' });

    // 异步运行工作流
    const workflowPromise = runWorkflow(id, task.video_path);
    runningWorkflows.set(id, workflowPromise);

    workflowPromise
      .then(result => {
        runningWorkflows.delete(id);
        if (result.success) {
          logger.success('工作流完成', id);
        } else {
          logger.error(`工作流失败: ${result.error}`, id);
        }
      })
      .catch(err => {
        runningWorkflows.delete(id);
        logger.error(`工作流异常: ${err.message}`, id);
      });

    res.json({
      success: true,
      message: '工作流已启动',
      taskId: id
    });
  } catch (err) {
    logger.error(`启动工作流失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/tasks/:id/status
 * 查询任务进度
 */
router.get('/tasks/:id/status', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    const steps = stepOps.getByTask(id);

    res.json({
      success: true,
      task: {
        id: task.id,
        videoName: task.video_name,
        status: task.status,
        currentStep: task.current_step,
        progress: task.progress,
        errorMessage: task.error_message,
        createdAt: task.created_at,
        updatedAt: task.updated_at
      },
      steps: steps.map(step => ({
        name: step.step_name,
        order: step.step_order,
        status: step.status,
        outputPath: step.output_path,
        errorMessage: step.error_message,
        startedAt: step.started_at,
        completedAt: step.completed_at
      }))
    });
  } catch (err) {
    logger.error(`查询任务状态失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tasks/:id/cancel
 * 取消任务
 */
router.post('/tasks/:id/cancel', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    if (task.status !== 'processing') {
      return res.status(400).json({ error: '只能取消处理中的任务' });
    }

    // 更新状态
    taskOps.update(id, {
      status: 'failed',
      error_message: '用户取消'
    });

    logger.info(`任务已取消: ${id}`);

    res.json({
      success: true,
      message: '任务已取消'
    });
  } catch (err) {
    logger.error(`取消任务失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tasks/:id/retry
 * 重试失败的任务
 */
router.post('/tasks/:id/retry', async (req, res) => {
  try {
    await ensureDbInit();

    const { id } = req.params;
    const task = taskOps.get(id);

    if (!task) {
      return res.status(404).json({ error: '任务不存在' });
    }

    if (task.status !== 'failed') {
      return res.status(400).json({ error: '只能重试失败的任务' });
    }

    // 重置状态
    taskOps.update(id, {
      status: 'pending',
      progress: 0,
      current_step: null,
      error_message: null
    });

    // 重置步骤状态
    const steps = stepOps.getByTask(id);
    for (const step of steps) {
      stepOps.update(step.id, {
        status: 'pending',
        output_path: null,
        error_message: null,
        started_at: null,
        completed_at: null
      });
    }

    // 异步运行工作流
    const workflowPromise = runWorkflow(id, task.video_path);
    runningWorkflows.set(id, workflowPromise);

    workflowPromise
      .then(result => {
        runningWorkflows.delete(id);
      })
      .catch(err => {
        runningWorkflows.delete(id);
        logger.error(`重试失败: ${err.message}`, id);
      });

    res.json({
      success: true,
      message: '任务已重新启动',
      taskId: id
    });
  } catch (err) {
    logger.error(`重试任务失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;