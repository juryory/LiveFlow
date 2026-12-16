const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const root = path.resolve(__dirname, process.argv.includes('--offline') ? '../release/large-v2/win-unpacked/resources/app' : '../release/win-unpacked/resources/app');
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.equal(metadata.main, 'desktop/main.cjs');
for (const name of ['data', 'upload', 'logs', 'server-data', '.env', 'config/.env', 'script/test_image_gen.js']) {
  assert.equal(fs.existsSync(path.join(root, name)), false, `${name} must not ship in the desktop package`);
}
for (const name of ['desktop/main.cjs', 'desktop/service.cjs', 'app/product-server.js', 'web/dist/index.html',
  'script/canvas_asr.py', 'script/01_transcode.js', 'agent/HTML参考网页.html', 'node_modules/sql.js/dist/sql-wasm.wasm']) {
  assert.ok(fs.statSync(path.join(root, name)).size > 0, `Missing required resource: ${name}`);
}
console.log('Desktop package resources and private-data exclusions verified');
