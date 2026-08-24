/**
 * 任务取消登记（进程内）
 *
 * 工作流由 app/routes/workflow.js 直接 runWorkflow() 起在 server 同一进程，
 * 所以取消请求用内存标记传递即可：取消接口打标，长循环在检查点自行退出。
 */

const cancelled = new Set();

class CancelledError extends Error {
  constructor(message = '任务已被用户取消') {
    super(message);
    this.name = 'CancelledError';
    this.cancelled = true;
  }
}

/**
 * 标记任务取消，正在运行的循环会在下一个检查点退出
 * @param {string} taskId
 */
const requestCancel = (taskId) => {
  if (!taskId) return;
  cancelled.add(String(taskId));
};

/**
 * @param {string} taskId
 * @returns {boolean}
 */
const isCancelled = (taskId) => Boolean(taskId) && cancelled.has(String(taskId));

/**
 * 任务开始/结束时清理标记，避免重试时被上一轮的取消误伤
 * @param {string} taskId
 */
const clearCancel = (taskId) => {
  if (!taskId) return;
  cancelled.delete(String(taskId));
};

/**
 * 长循环的检查点：已取消则抛出 CancelledError
 * @param {string} taskId
 */
const throwIfCancelled = (taskId) => {
  if (isCancelled(taskId)) {
    throw new CancelledError();
  }
};

/**
 * 判断异常是否为取消导致（跨模块用属性判断，避免 instanceof 受多份实例影响）
 * @param {Error} err
 * @returns {boolean}
 */
const isCancellation = (err) => Boolean(err && err.cancelled);

module.exports = {
  CancelledError,
  requestCancel,
  isCancelled,
  clearCancel,
  throwIfCancelled,
  isCancellation
};
