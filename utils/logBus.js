/**
 * In-memory log event bus for SSE streaming.
 */
const EventEmitter = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(200);

function emit(taskId, event) {
  if (!taskId) return;
  bus.emit(`task:${String(taskId)}`, event);
}

function subscribe(taskId, listener) {
  const key = `task:${String(taskId)}`;
  bus.on(key, listener);
  return () => bus.off(key, listener);
}

module.exports = { emit, subscribe };
