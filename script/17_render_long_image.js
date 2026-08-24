/**
 * 把 HTML 长图页面用无头 Chromium 整页截图为一张 PNG 长图。
 * 依赖 puppeteer-core + 一个外部 Chrome/Chromium（路径经设置页 CHROME_PATH 配置）。
 * 页面固定 860px 宽（与 HTML提示词 一致），deviceScaleFactor=2 输出高清长图。
 *
 * 注意：服务器需安装中文字体（如 fonts-noto-cjk），否则截图会出现方块乱码。
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const PAGE_WIDTH = 860;
// snap 安装的浏览器路径（/snap/bin/xxx、/snap/chromium/...）
const SNAP_PATH_RE = /(^|\/)snap\//i;

// 把本地文件路径转成 file:// URL（正斜杠），兼容 Windows 盘符
const toFileUrl = (absPath) => {
  let p = path.resolve(absPath).split(path.sep).join('/');
  if (!p.startsWith('/')) p = `/${p}`; // Windows: C:/... -> /C:/...
  return `file://${encodeURI(p)}`;
};

// 优先用本地 HTTP 加载（http://127.0.0.1:端口/files/<rel>）：
// 本进程内就跑着 Express，/files 静态已挂载 upload 目录。
// snap 版 Chromium 受 AppArmor 限制读不了 /www 下的文件，但能访问 localhost，
// 走 HTTP 即可绕开文件沙盒；拿不到相对路径时回退 file://（如独立 CLI、非 upload 路径）。
const resolvePageUrl = (absPath) => {
  const norm = String(absPath || '').replace(/\\/g, '/');
  const idx = norm.toLowerCase().lastIndexOf('/upload/');
  if (idx >= 0) {
    const rel = norm.slice(idx + '/upload/'.length).split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const port = (config.server && config.server.port) || 3000;
    return `http://127.0.0.1:${port}/files/${rel}`;
  }
  return toFileUrl(absPath);
};

const renderHtmlToImage = async (htmlPath, outputPath, taskId = null) => {
  logger.step('渲染HTML长图', 'start', taskId);

  if (!fs.existsSync(htmlPath)) {
    throw new Error(`找不到 HTML 文件: ${htmlPath}`);
  }
  const execPath = config.tools.chromePath;
  if (!execPath) {
    throw new Error('未配置 Chrome/Chromium 可执行文件路径 (CHROME_PATH)');
  }
  if (!fs.existsSync(execPath)) {
    throw new Error(`Chrome/Chromium 不存在: ${execPath}`);
  }
  // snap 版 Chromium 要求进程处于 snap 自己的 cgroup/会话中，
  // 从 systemd 服务（如宝塔 bt.service）里启动必定失败：
  // "/system.slice/bt.service is not a snap cgroup"。这里提前拦下并给出可操作提示。
  if (SNAP_PATH_RE.test(execPath)) {
    throw new Error(
      'snap 版 Chromium 无法从后台服务进程启动（snap cgroup 限制）。'
      + '请改用独立版 Chrome：cd 项目目录后执行 '
      + 'PUPPETEER_DOWNLOAD_BASE_URL=https://cdn.npmmirror.com/binaries/chrome-for-testing '
      + 'npx @puppeteer/browsers install chrome@stable，'
      + '再把打印出的 chrome 绝对路径填到设置页的 CHROME_PATH'
    );
  }

  // 延迟 require，未安装 puppeteer-core 时给出清晰提示（本步为软失败，不阻断工作流）
  let puppeteer;
  try {
    puppeteer = require('puppeteer-core');
  } catch (_) {
    throw new Error('未安装 puppeteer-core，请在服务器执行 npm install');
  }

  ensureDir(path.dirname(outputPath));

  const browser = await puppeteer.launch({
    executablePath: execPath,
    // puppeteer v24：true 即新版 headless；不用已废弃的 'new'
    headless: true,
    // N150/低内存服务器：禁沙盒/共享内存/GPU，避免崩溃
    // 缩放交给 setViewport 的 deviceScaleFactor，不在此处 --force-device-scale-factor（否则叠加）
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu'
    ]
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: PAGE_WIDTH, height: 1200, deviceScaleFactor: 2 });

    // 自包含页面本地加载即可；给外部字体/资源留最多 30s，超时也继续截图
    const pageUrl = resolvePageUrl(htmlPath);
    logger.info(`截图加载: ${pageUrl}`, taskId);
    try {
      await page.goto(pageUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    } catch (err) {
      logger.warn(`页面加载未达 networkidle（继续截图）: ${err.message}`, taskId);
    }

    // 等字体就绪，避免截到 fallback 字形
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) {
        try { await document.fonts.ready; } catch (_) { /* ignore */ }
      }
    });

    await page.screenshot({ path: outputPath, fullPage: true, type: 'png' });
  } finally {
    await browser.close();
  }

  logger.step('渲染HTML长图', 'complete', taskId);
  logger.success(`长图已保存: ${outputPath}`, taskId);
  return outputPath;
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 17_render_long_image.js <HTML文件> <PNG输出文件>');
    process.exit(1);
  }
  runCli(async () => {
    const imagePath = await renderHtmlToImage(args[0], args[1]);
    console.log(`长图: ${imagePath}`);
  });
}

module.exports = {
  renderHtmlToImage
};
