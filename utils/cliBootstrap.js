/**
 * CLI 入口引导
 *
 * config 的取值优先级是 DB 缓存 > process.env > 默认值，而 DB 缓存要靠
 * settingsStore.init() 填充。server.js 和 workflow.js 会做这件事，单独用
 * `node script/xx.js` 跑脚本时则没人做，密钥类配置只能落到 process.env，
 * 于是报 SecretIdNotFound 之类的假密钥错误。这里统一补上。
 */

const { initDatabase, settingsOps } = require('../app/database');
const { settingsStore } = require('../config/settingsStore');

let bootstrapPromise = null;

/**
 * 加载数据库中的设置到 settingsStore（幂等）
 * @returns {Promise<void>}
 */
const bootstrapCli = () => {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      await initDatabase();
      settingsStore.init(settingsOps);
    })();
  }
  return bootstrapPromise;
};

/**
 * 包装 CLI 主逻辑：先加载配置再执行，统一错误输出与退出码
 * @param {() => Promise<void>} main
 */
const runCli = (main) => {
  bootstrapCli()
    .then(main)
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
};

module.exports = { bootstrapCli, runCli };
