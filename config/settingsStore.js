/**
 * 设置存储单例
 * 读取优先级：当前执行作用域 > DB 缓存 > process.env > 默认值
 */

const {AsyncLocalStorage} = require('async_hooks');
const executionSettings = new AsyncLocalStorage();
let _settingsOps = null;
const cache = {};

const settingsStore = {
  /**
   * 从数据库加载所有设置到内存缓存
   * @param {object} db - database 模块（传入 settingsOps）
   */
  init(settingsOps) {
    const all = settingsOps.getAll();
    _settingsOps = settingsOps;
    for (const key of Object.keys(cache)) delete cache[key];
    Object.assign(cache, all);
  },

  /**
   * 获取设置值
   * 优先级：DB缓存 > process.env > defaultValue
   */
  get(key, defaultValue = undefined) {
    const scoped = executionSettings.getStore();
    if (scoped && Object.prototype.hasOwnProperty.call(scoped, key)
      && scoped[key] !== undefined && scoped[key] !== null && scoped[key] !== '') {
      return scoped[key];
    }
    if (cache[key] !== undefined && cache[key] !== null && cache[key] !== '') {
      return cache[key];
    }
    if (process.env[key] !== undefined && process.env[key] !== '') {
      return process.env[key];
    }
    return defaultValue;
  },

  /** Run one node with request-local overrides; never persist them globally. */
  scopedRun(overrides, callback) {
    const parent = executionSettings.getStore() || {};
    return executionSettings.run({...parent, ...overrides}, callback);
  },

  /**
   * 设置单个值（更新缓存并持久化到DB）
   */
  set(key, value) {
    if (typeof _settingsOps?.set === 'function') {
      _settingsOps.set(key, value);
    }
    cache[key] = value;
  },

  /**
   * 批量设置（更新缓存并持久化到DB）
   */
  setMany(obj) {
    if (typeof _settingsOps?.setMany === 'function') {
      _settingsOps.setMany(obj);
    }
    Object.assign(cache, obj);
  },

  /**
   * 返回所有缓存的设置值
   */
  getAll() {
    return { ...cache };
  }
};

module.exports = { settingsStore };
