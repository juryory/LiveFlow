const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');

function runEdition(t, edition) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-edition-'));
  const child = spawn(process.execPath, ['-e', "require('./app/product-server').startProductServer({port:0}).then(({url})=>console.log('READY '+url)).catch(e=>{console.error(e);process.exit(1)})"], {
    cwd: path.resolve(__dirname, '../..'), windowsHide: true,
    env: {...process.env, LIVEFLOW_EDITION: edition, LIVEFLOW_HOME: home, LIVEFLOW_HOST: '127.0.0.1',
      LIVEFLOW_TRUST_PROXY: edition === 'cloud' ? '1' : '', ASR_PROVIDER: ''},
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(async () => {
    child.kill();
    if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
    assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
    assert.ok(path.basename(home).startsWith('liveflow-edition-'));
    fs.rmSync(home, {recursive: true, force: true});
  });
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    const timer = setTimeout(() => reject(new Error(`Edition startup timeout: ${errors}`)), 15000);
    child.stderr.on('data', chunk => {errors += chunk;});
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /READY (http:\/\/[^\s]+)/.exec(output);
      if (match) {clearTimeout(timer);resolve({url: match[1], home});}
    });
    child.once('exit', code => {clearTimeout(timer);reject(new Error(`Edition exited ${code}: ${errors}`));});
    child.once('error', error => {clearTimeout(timer);reject(error);});
  });
}

for (const edition of ['local', 'cloud']) test(`${edition} edition uses isolated writable data and exposes matching ASR capabilities`, async t => {
  const {url, home} = await runEdition(t, edition);
  const endpoint = route => new URL(`/api/canvas${route}`, url);
  const catalog = await (await fetch(endpoint('/catalog'))).json();
  assert.equal(catalog.runtime.edition, edition);
  const fields = catalog.scripts.find(script => script.key === 'asr').parameters;
  assert.equal(fields.find(field => field.key === 'provider').options.some(option => option.value === 'local'), edition === 'local');
  assert.equal(fields.some(field => field.key === 'device'), edition === 'local');
  let headers = {'Content-Type': 'application/json'};
  if (edition === 'cloud') {
    const password = fs.readFileSync(path.join(home, 'data', 'initial-admin-password.txt'), 'utf8').trim();
    const login = await fetch(endpoint('/settings/auth/login'), {method: 'POST', headers, body: JSON.stringify({password})});
    headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  }
  const settings = await (await fetch(endpoint('/settings'), {headers})).json();
  assert.equal(settings.settings.ASR_PROVIDER, edition === 'local' ? 'local' : 'tencent');
  const project = await (await fetch(endpoint('/projects'), {method: 'POST', headers, body: JSON.stringify({name: '隔离项目'})})).json();
  assert.ok(fs.existsSync(path.join(home, 'data', 'canvas', 'projects', `${project.id}.json`)));
  if (edition === 'cloud') {
    const response = await fetch(endpoint('/settings'), {method: 'PUT', headers, body: JSON.stringify({settings: {ASR_PROVIDER: 'local'}})});
    assert.equal(response.status, 400);
    const origin = new URL(url).origin.replace('http:', 'https:');
    const proxyHeaders = {...headers, Origin: origin, 'X-Forwarded-Proto': 'https'};
    const saved = await fetch(endpoint('/settings'), {method: 'PUT', headers: proxyHeaders, body: JSON.stringify({settings: {AI_TEMPERATURE: '0.5'}})});
    assert.equal(saved.status, 200, 'same-origin settings writes survive HTTPS termination at the trusted proxy');
    const foreign = await fetch(endpoint('/settings'), {method: 'PUT', headers: {...proxyHeaders, Origin: 'https://unrelated.invalid'}, body: JSON.stringify({settings: {AI_TEMPERATURE: '0.6'}})});
    assert.equal(foreign.status, 403);
  }
});

test('cloud rejects explicitly local ASR nodes even if imported from desktop', () => {
  const previous = process.env.LIVEFLOW_EDITION;
  process.env.LIVEFLOW_EDITION = 'cloud';
  try {
    assert.throws(() => require('./universal-asr').normalizeAsrParameters({provider: 'local'}), /服务器版使用云端语音识别/);
  } finally {
    if (previous === undefined) delete process.env.LIVEFLOW_EDITION;else process.env.LIVEFLOW_EDITION = previous;
  }
});
