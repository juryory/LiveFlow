/** Local canvas product server: no legacy task migration or cleanup scheduler. */
const express = require('express');
const path = require('path');
const config = require('../config');
const {settingsStore} = require('../config/settingsStore');
const {createCanvasRouter} = require('./routes/canvas');
const {createSettingsRepository} = require('./canvas/settings-repository');
const {createSettingsRouter} = require('./canvas/settings-router');

async function start() {
  const repository = await createSettingsRepository(path.join(config.server.dataDir, 'liveflow.db'));
  const port = Number(process.env.CANVAS_PORT) || 3000;
  // The existing HTML screenshot script resolves /files using config.server.port.
  settingsStore.init({...repository, getAll: () => ({...repository.getAll(), PORT: String(port)})});
  const app = express();
  app.use(express.json({limit: '3mb'}));
  const canvas = createCanvasRouter();
  const lan = require('./canvas/lan').createLan(canvas);
  app.use('/api/canvas/settings', createSettingsRouter({lan}));
  app.use('/api/canvas', canvas);
  app.use('/canvas', express.static(path.join(__dirname, '..', 'web', 'dist')));
  // Existing screenshot script resolves files through this local URL.
  app.use('/files', express.static(config.server.uploadDir, {setHeaders(res, file) {
    if (/\.html?$/i.test(file)) res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  }}));
  app.get('/health', (req, res) => res.json({status: 'ok', service: 'canvas'}));
  app.listen(port, '127.0.0.1', () => console.log(`LiveFlow canvas API: http://127.0.0.1:${port}`)).once('close',lan.stop);
}
start().catch(error => { console.error(error.message); process.exitCode = 1; });
