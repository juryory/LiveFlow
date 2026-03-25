/**
 * 设置存储单例
 * 读取优先级：DB 缓存 > process.env > 默认值
 */

let _settingsOps = null;
const cache = {};

const settingsStore = {
  /**
   * 从数据库加载所有设置到内存缓存
   * @param {object} db - database 模块（传入 settingsOps）
   */
  init(settingsOps) {
    _settingsOps = settingsOps;
    const all = settingsOps.getAll();
    Object.assign(cache, all);
  },

  /**
   * 获取设置值
   * 优先级：DB缓存 > process.env > defaultValue
   */
  get(key, defaultValue = undefined) {
    if (cache[key] !== undefined && cache[key] !== null && cache[key] !== '') {
      return cache[key];
    }
    if (process.env[key] !== undefined && process.env[key] !== '') {
      return process.env[key];
    }
    return defaultValue;
  },

  /**
   * 设置单个值（更新缓存并持久化到DB）
   */
  set(key, value) {
    cache[key] = value;
    if (_settingsOps) {
      _settingsOps.set(key, value);
    }
  },

  /**
   * 批量设置（更新缓存并持久化到DB）
   */
  setMany(obj) {
    Object.assign(cache, obj);
    if (_settingsOps) {
      _settingsOps.setMany(obj);
    }
  },

  /**
   * 返回所有缓存的设置值
   */
  getAll() {
    return { ...cache };
  }
};

module.exports = { settingsStore };
