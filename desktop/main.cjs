const {app, safeStorage, BrowserWindow, utilityProcess, dialog, shell} = require('electron');
const path = require('path');
const fs = require('fs');

app.setName('LiveFlow');
let window, worker, quitting = false;
const smoke = process.argv.includes('--smoke-test');
const reportFile = process.env.LIVEFLOW_SMOKE_REPORT;
function report(value) {
  if (smoke && reportFile) fs.writeFileSync(reportFile, JSON.stringify(value, null, 2));
}
function fail(message) {
  quitting = true;
  worker?.kill();
  report({ok: false, error: message});
  if (!smoke) dialog.showErrorBox('LiveFlow 启动失败', message);
  app.exit(1);
}
function external(url) {
  try {if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url);} catch (_) {}
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {if (window) {if (window.isMinimized()) window.restore();window.show();window.focus();}});
  app.whenReady().then(async () => {
    const home = process.env.LIVEFLOW_HOME || path.join(app.getPath('userData'), 'workspace');
    fs.mkdirSync(home, {recursive: true});
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Windows 本机密钥保护不可用，无法安全启动');
    const keyFile = path.join(home,'workspace.key');
    let key;
    if (fs.existsSync(keyFile)) {
      key = (await safeStorage.decryptStringAsync(fs.readFileSync(keyFile))).result;
    } else {
      key = require('crypto').randomBytes(32).toString('base64');
      fs.writeFileSync(keyFile,await safeStorage.encryptStringAsync(key),{flag:'wx',mode:0o600});
    }
    worker = utilityProcess.fork(path.join(__dirname, 'service.cjs'), [], {
      serviceName: 'LiveFlow 服务', stdio: 'pipe',
      env: {...process.env, LIVEFLOW_EDITION: 'local', LIVEFLOW_HOME: home, LIVEFLOW_HOST: '127.0.0.1'}
    });
    const desktopToken = require('crypto').randomBytes(32).toString('hex');
    worker.postMessage({type:'startup',key,desktopToken,runtimeDir:path.join(process.resourcesPath,'runtime')});
    key = undefined;
    const startup = setTimeout(() => fail('本地服务启动超时，请检查数据目录权限。'), 60000);
    worker.stdout?.on('data', chunk => process.stdout.write(chunk));
    worker.stderr?.on('data', chunk => process.stderr.write(chunk));
    worker.on('exit', code => {clearTimeout(startup);if (!quitting) fail(`本地服务已停止（${code}），请重新打开软件。`);});
    worker.on('message', async message => {
      if (message.type === 'error') {clearTimeout(startup);fail(message.message);return;}
      if (message.type !== 'ready') return;
      clearTimeout(startup);
      window = new BrowserWindow({width: 1480, height: 960, minWidth: 1024, minHeight: 700,
        title: 'LiveFlow', icon: path.join(__dirname, '..', 'assets', 'liveflow-logo.png'),
        backgroundColor: '#141416', show: !smoke,
        webPreferences: {devTools: !app.isPackaged, contextIsolation: true, nodeIntegration: false, sandbox: true,
          offscreen: smoke, backgroundThrottling: !smoke}});
      window.setMenuBarVisibility(false);
      const origin = new URL(message.url).origin;
      // Local service routes are private to this window. Never send the session token to cloud providers.
      const contents=window.webContents;
      contents.session.webRequest.onBeforeSendHeaders((details,callback)=>{
        const url=new URL(details.url);
        const headers=details.requestHeaders;
        delete headers['X-LiveFlow-Desktop'];
        if (url.origin===origin && url.pathname.startsWith('/api/canvas') && details.webContentsId===contents.id) {
          headers['X-LiveFlow-Desktop']=desktopToken;
        }
        callback({requestHeaders:headers});
      });
      window.webContents.setWindowOpenHandler(({url}) => {external(url);return {action: 'deny'};});
      window.webContents.on('will-navigate', (event, url) => {
        if (new URL(url).origin !== origin) {event.preventDefault();external(url);}
      });
      window.on('closed', () => {window = null;app.quit();});
      try {
        await window.loadURL(message.url);
        if (smoke) {
          const response = await fetch(new URL('/api/canvas/catalog', message.url),{headers:{'X-LiveFlow-Desktop':desktopToken}});
          const catalog = await response.json();
          if (!response.ok || !catalog.scripts?.length) throw new Error('节点目录无法加载');
          let rendered = false;
          for (let attempt = 0; attempt < 100; attempt++) {
            rendered = await window.webContents.executeJavaScript("(() => {const select = document.querySelector('[aria-label=\"切换项目\"]');return Boolean(select && !select.disabled && select.value);})()");
            if (rendered) break;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          if (!rendered) throw new Error('工作台界面未成功渲染');
          await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          if (reportFile) fs.writeFileSync(`${reportFile}.png`, (await window.webContents.capturePage()).toPNG());
          report({ok: true, rendered, title: window.getTitle(), edition: catalog.runtime?.edition, home, scripts: catalog.scripts.length});
          app.quit();
        }
      } catch (error) {fail(error.message);}
    });
  }).catch(error => fail(error.message));
  app.on('before-quit', () => {quitting = true;worker?.kill();});
  app.on('window-all-closed', () => app.quit());
}
