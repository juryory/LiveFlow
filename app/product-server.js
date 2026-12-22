const express = require('express');
const fs = require('fs');
const path = require('path');
const {runtime} = require('../config/runtime');
const {settingsStore} = require('../config/settingsStore');
const {createCanvasRouter} = require('./routes/canvas');
const {createSettingsRepository} = require('./canvas/settings-repository');
const {createSettingsRouter} = require('./canvas/settings-router');

async function startProductServer({vaultKey, desktopToken, runtimeDir, port = Number(process.env.LIVEFLOW_PORT || 3000), host = process.env.LIVEFLOW_HOST || '127.0.0.1'} = {}) {
  const profile = runtime();
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('LIVEFLOW_PORT 无效');
  if (profile.local && host !== '127.0.0.1') throw new Error('本地版服务仅允许监听 127.0.0.1');
  for (const directory of [profile.dataDir, profile.uploadDir, profile.logDir]) fs.mkdirSync(directory, {recursive: true});
  const raw = await createSettingsRepository(path.join(profile.dataDir, 'liveflow.db'));
  const repository = profile.local && vaultKey ? require('./canvas/local-vault').protectRepository(raw,vaultKey) : raw;
  const settings = repository.getAll();
  if (repository.protected && runtimeDir) {
    const patch = require('./canvas/local-paths').missing(settings,runtimeDir);
    if (Object.keys(patch).length) repository.setMany(patch);
  }
  if (!settings.ASR_PROVIDER) repository.setMany({ASR_PROVIDER: profile.local ? 'local' : 'tencent'});
  settingsStore.init(repository);
  if (!profile.local) {
    const password = require('../utils/settingsAuth').ensureInitialPassword(profile.dataDir);
    if (password) console.log(`首次设置密码已保存至 ${path.join(profile.dataDir, 'initial-admin-password.txt')}`);
  }
  const ffmpeg = settingsStore.get('FFMPEG_PATH', '');
  if (ffmpeg) require('fluent-ffmpeg').setFfmpegPath(ffmpeg);
  const app = express();
  app.disable('x-powered-by');
  if (!profile.local && process.env.LIVEFLOW_TRUST_PROXY) {
    const hops = Number(process.env.LIVEFLOW_TRUST_PROXY);
    if (!Number.isInteger(hops) || hops < 1) throw new Error('LIVEFLOW_TRUST_PROXY 必须为可信反向代理的层数');
    app.set('trust proxy', hops);
  }
  if (desktopToken) app.use('/api/canvas',(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (req.get('X-LiveFlow-Desktop')!==desktopToken) return res.sendStatus(403);
    next();
  });
  app.use(express.json({limit: '3mb'}));
  const canvas = createCanvasRouter();
  const lan = require('./canvas/lan').createLan(canvas);
  app.use('/api/canvas/settings', createSettingsRouter({runtimeDir,lan,protectedDesktop:!!repository.protected, service:canvas.canvasService}));
  if (!profile.local) require('./canvas/drive').mountDrive(app,canvas.canvasService,profile);
  app.use('/api/canvas', canvas);
  app.use('/canvas', express.static(path.join(__dirname, '..', 'web', 'dist')));
  app.use('/files', express.static(profile.uploadDir, {setHeaders(res, file) {
    if (/\.html?$/i.test(file)) res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  }}));
  app.get('/', (req, res) => res.redirect('/canvas/'));
  app.get('/health', (req, res) => res.json({status: 'ok', service: 'liveflow', edition: profile.edition}));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener));
    listener.once('error', reject);
  });
  server.once('close',lan.stop);
  const address = server.address();
  // Screenshot generation needs the port actually selected by the OS.
  process.env.PORT = String(address.port);
  settingsStore.init({...repository, getAll: () => ({...repository.getAll(), PORT: String(address.port)})});
  const url = `http://127.0.0.1:${address.port}/canvas/`;
  console.log(`LiveFlow ${profile.edition}: ${url}`);
  return {app, server, url};
}
module.exports = {startProductServer};
