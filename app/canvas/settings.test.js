const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const {createSettingsRepository} = require('./settings-repository');
const {createSettingsRouter, saveSettings, getSettingsSnapshot} = require('./settings-router');
const {settingsStore} = require('../../config/settingsStore');
const auth = require('../../utils/settingsAuth');

async function fixture(t, initial = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-settings-'));
  const file = path.join(directory, 'liveflow.db');
  const repository = await createSettingsRepository(file);
  if (Object.keys(initial).length) repository.setMany(initial);
  const original = settingsStore.getAll();
  settingsStore.init(repository);
  t.after(() => {
    settingsStore.init({getAll: () => original});
    auth.clearAllSettingsSessions();
    assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(directory).startsWith('liveflow-settings-'));
    fs.rmSync(directory, {recursive: true, force: true});
  });
  return {file, directory, repository};
}
async function http(t, initial = {}) {
  const fixtureValue = await fixture(t, initial);
  const app = express();
  app.use(express.json());
  app.use('/api/canvas/settings', createSettingsRouter());
  const server = await new Promise(resolve => {const value = app.listen(0, '127.0.0.1', () => resolve(value));});
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const base = `http://127.0.0.1:${server.address().port}/api/canvas/settings`;
  const request = (suffix = '', {method = 'GET', body, headers = {}} = {}) => fetch(base + suffix, {method, headers: {'Content-Type': 'application/json', ...headers}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
  return {...fixtureValue, request, base};
}
const modelSource = (id = 'fixture-provider', capability = 'text') => ({
  id, name: 'Fixture provider', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-provider-secret',
  models: [{id: 'fixture-model', label: 'Fixture model', capabilities: [capability], supportsReasoning: capability === 'text'}]
});

test('configuration export/import round trip protects secrets and validates before persistence', async t => {
  const f = await http(t, {TENCENT_SECRET_KEY: 'fixture-cloud-secret'});
  saveSettings({modelSources: [modelSource()], taskBindings: {}});
  const exported = await f.request('/export', {method: 'POST', body: {includeSecrets: false}});
  assert.equal(exported.status, 200);
  assert.equal(exported.headers.get('cache-control'), 'no-store');
  const redacted = await exported.json();
  assert.equal(redacted.settings.TENCENT_SECRET_KEY, undefined);
  assert.equal(redacted.modelSources[0].apiKey, undefined);
  assert.ok(!JSON.stringify(redacted).includes('fixture-provider-secret'));
  redacted.settings.COS_BUCKET = 'imported-bucket';
  assert.equal((await f.request('/import', {method: 'POST', body: redacted})).status, 200);
  assert.equal(settingsStore.get('COS_BUCKET'), 'imported-bucket');
  const full = await (await f.request('/export', {method: 'POST', body: {includeSecrets: true}})).json();
  assert.equal(full.settings.TENCENT_SECRET_KEY, 'fixture-cloud-secret');
  assert.equal(full.modelSources[0].apiKey, 'fixture-provider-secret');
  const before = fs.readFileSync(f.file);
  assert.equal((await f.request('/import', {method: 'POST', body: {...full, settings: {COS_BUCKET: 'bad-change', AI_TOP_P: 99}}})).status, 400);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal((await f.request('/import', {method: 'POST', body: {...full, version: 2}})).status, 400);
  assert.equal((await f.request('/export', {method: 'POST', body: {includeSecrets: true}, headers: {Origin: 'https://untrusted.example'}})).status, 403);
});

test('settings repository does not create a database on read and persists only the settings table', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.repository.getAll(), {});
  assert.equal(fs.existsSync(f.file), false);
  const SQL = await require('sql.js')();
  const database = new SQL.Database();
  database.run("CREATE TABLE tasks (id TEXT PRIMARY KEY, note TEXT); INSERT INTO tasks VALUES ('legacy', 'preserve this task')");
  fs.writeFileSync(f.file, Buffer.from(database.export()));
  database.close();
  f.repository.setMany({COS_BUCKET: 'fixture-bucket', COS_REGION: 'fixture-region'});
  const reopened = await createSettingsRepository(f.file);
  assert.deepEqual(reopened.getAll(), {COS_BUCKET: 'fixture-bucket', COS_REGION: 'fixture-region'});
  const check = new SQL.Database(fs.readFileSync(f.file));
  assert.deepEqual(check.exec('SELECT * FROM tasks')[0].values, [['legacy', 'preserve this task']]);
  assert.equal(check.exec("SELECT name FROM sqlite_master WHERE name='task_steps'").length, 0);
  check.close();
});

test('repository write failure preserves disk and settings cache without leaving a temporary database', async t => {
  const f = await fixture(t, {COS_BUCKET: 'fixture-original'});
  const before = fs.readFileSync(f.file);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.file) throw Object.assign(new Error('fixture disk failure'), {code: 'EACCES'});
    return rename(from, to);
  });
  assert.throws(() => settingsStore.setMany({COS_BUCKET: 'fixture-next'}), /fixture disk failure/);
  assert.equal(settingsStore.get('COS_BUCKET'), 'fixture-original');
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.deepEqual(fs.readdirSync(f.directory), ['liveflow.db']);
});

test('settings router masks credentials, preserves blank secrets and saves models and task bindings durably', async t => {
  const f = await http(t);
  let response = await f.request('/auth/status');
  assert.deepEqual(await response.json(), {enabled: false, authenticated: true});
  response = await f.request('', {method: 'PUT', body: {
    settings: {TENCENT_SECRET_ID: ' fixture-tencent-id ', TENCENT_SECRET_KEY: ' fixture-tencent-key ', COS_BUCKET: 'fixture-bucket', COS_REGION: 'ap-guangzhou'},
    modelSources: [modelSource()], taskBindings: {
      summary: {sourceId: 'fixture-provider', modelId: 'fixture-model', reasoningMode: 'deep'},
      smartCut: {sourceId: 'fixture-provider', modelId: 'fixture-model', reasoningMode: 'normal'}
    }
  }});
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.settings.TENCENT_SECRET_ID, '__SET__');
  assert.equal(saved.settings.TENCENT_SECRET_KEY, '__SET__');
  assert.equal(saved.modelSources[0].apiKey, '__SET__');
  assert.equal(saved.taskBindings.summary.reasoningMode, 'deep');
  assert.ok(saved.tasks.some(task=>task.key==='smartCut' && task.capability==='text'));
  assert.equal(require('./parameters').parameterSchema('cut_pick').find(field=>field.key==='modelTask').default,'smartCut');
  assert.equal(require('../../config/ai').getTaskModel('smartCut').reasoningMode,'normal');
  const serialized = JSON.stringify(saved);
  for (const secret of ['fixture-tencent-id', 'fixture-tencent-key', 'fixture-provider-secret']) assert.ok(!serialized.includes(secret));
  const source = saved.modelSources[0];
  source.apiKey = '';
  response = await f.request('', {method: 'PUT', body: {settings: {TENCENT_SECRET_ID: '__SET__', TENCENT_SECRET_KEY: '   ', AI_TEMPERATURE: 0}, modelSources: [source]}});
  assert.equal(response.status, 200);
  const disk = (await createSettingsRepository(f.file)).getAll();
  assert.equal(disk.TENCENT_SECRET_ID, 'fixture-tencent-id');
  assert.equal(disk.TENCENT_SECRET_KEY, 'fixture-tencent-key');
  assert.equal(disk.AI_TEMPERATURE, '0');
  assert.equal(JSON.parse(disk.MODEL_SOURCES_JSON)[0].apiKey, 'fixture-provider-secret');
  assert.equal(require('../../config').cos.bucket, 'fixture-bucket');
  assert.equal(require('../../config').tencent.secretKey, 'fixture-tencent-key');
});

test('all validation happens before a settings write, including model capability and URL errors', async t => {
  const f = await fixture(t);
  getSettingsSnapshot();
  const beforeDisk = fs.readFileSync(f.file), beforeCache = settingsStore.getAll();
  for (const payload of [
    {settings: {PORT: '9999'}},
    {settings: {AI_TEMPERATURE: 5}},
    {settings: {SRT_SEGMENT_MINUTES: 1, SRT_OVERLAP_MINUTES: 1}},
    {settings: {COS_BUCKET: 'fixture-next'}, modelSources: [{...modelSource(), baseUrl: 'file:///secret'}]},
    {settings: {COS_BUCKET: 'fixture-next'}, modelSources: [{...modelSource(), protocol: 'unsupported'}]},
    {modelSources: [modelSource('provider', 'image')], taskBindings: {summary: {sourceId: 'provider', modelId: 'fixture-model'}}},
    {modelSources: [modelSource(), modelSource()]},
    {taskBindings: {nonexistent: null}},
    {settings: {IMAGE_SIZE_COVER: '3x4'}},
    {settings: {AI_TOP_P: {value: 0.5}}},
    {settings: {ASR_PROVIDER: 'unknown'}},
    {settings: {ASR_LOCAL_DEVICE: 'remote'}},
    {settings: {ASR_LOCAL_COMPUTE_TYPE: 'invalid'}}
  ]) {
    assert.throws(() => saveSettings(payload), error => error.status === 400);
    assert.deepEqual(fs.readFileSync(f.file), beforeDisk);
    assert.deepEqual(settingsStore.getAll(), beforeCache);
  }
});

test('source removal clears omitted stale task bindings while rejecting an explicitly invalid binding', async t => {
  await fixture(t);
  saveSettings({modelSources: [modelSource()], taskBindings: {summary: {sourceId: 'fixture-provider', modelId: 'fixture-model'}}});
  assert.throws(() => saveSettings({modelSources: [], taskBindings: {summary: {sourceId: 'fixture-provider', modelId: 'fixture-model'}}}), /不存在或能力不匹配/);
  const snapshot = saveSettings({modelSources: []});
  assert.deepEqual(snapshot.modelSources, []);
  assert.equal(snapshot.taskBindings.summary, null);
});

test('existing settings passwords require the old session authentication and logout revokes access', async t => {
  const f = await http(t, {SETTINGS_ACCESS_PASSWORD: auth.hashSettingsPassword('fixture-login-password')});
  let response = await f.request();
  assert.equal(response.status, 401);
  response = await f.request('/auth/login', {method: 'POST', body: {password: 'wrong'}});
  assert.equal(response.status, 401);
  response = await f.request('/auth/login', {method: 'POST', body: {password: 'fixture-login-password'}});
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  response = await f.request('', {headers: {Cookie: cookie}});
  assert.equal(response.status, 200);
  response = await f.request('/auth/logout', {method: 'POST', body: {}, headers: {Cookie: cookie}});
  assert.equal(response.status, 200);
  response = await f.request('', {headers: {Cookie: cookie}});
  assert.equal(response.status, 401);
});

test('password changes verify current credentials, persist only a hash, and revoke all sessions', async t => {
  const f = await http(t, {SETTINGS_ACCESS_PASSWORD: auth.hashSettingsPassword('fixture-old-password'), COS_BUCKET: 'preserved-bucket'});
  const login = async password => {
    const response = await f.request('/auth/login', {method: 'POST', body: {password}});
    return {status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0]};
  };
  const first = await login('fixture-old-password'), second = await login('fixture-old-password');
  const payload = {currentPassword: 'fixture-old-password', newPassword: 'fixture-new-password', confirmPassword: 'fixture-new-password'};
  const change = (body = payload, headers = {Cookie: first.cookie}) => f.request('/auth/password', {method: 'POST', body, headers});
  assert.equal((await change(payload, {})).status, 401);
  assert.equal((await change(payload, {Cookie: first.cookie, Origin: 'https://untrusted.invalid'})).status, 403);
  const before = fs.readFileSync(f.file);
  for (const body of [{...payload, currentPassword: 'wrong'}, {...payload, confirmPassword: 'mismatch'},
    {...payload, newPassword: 'short', confirmPassword: 'short'}, {...payload, newPassword: ' '.repeat(8), confirmPassword: ' '.repeat(8)},
    {...payload, newPassword: 'x'.repeat(129), confirmPassword: 'x'.repeat(129)},
    {...payload, newPassword: 'fixture-old-password', confirmPassword: 'fixture-old-password'}]) {
    assert.equal((await change(body)).status, 400);
    assert.deepEqual(fs.readFileSync(f.file), before);
  }
  const response = await change();
  assert.equal(response.status, 200);
  assert.ok(response.headers.get('set-cookie').includes('Max-Age=0'));
  assert.deepEqual(await response.json(), {enabled: true, authenticated: false});
  for (const Cookie of [first.cookie, second.cookie]) assert.equal((await f.request('', {headers: {Cookie}})).status, 401);
  assert.equal((await login('fixture-old-password')).status, 401);
  assert.equal((await login('fixture-new-password')).status, 200);
  const reopened = await createSettingsRepository(f.file);
  assert.equal(reopened.getAll().SETTINGS_ACCESS_PASSWORD, auth.hashSettingsPassword('fixture-new-password'));
  assert.equal(reopened.getAll().COS_BUCKET, 'preserved-bucket');
});

test('password write failures preserve the password and active session', async t => {
  const f = await http(t, {SETTINGS_ACCESS_PASSWORD: auth.hashSettingsPassword('fixture-old-password')});
  const login = await f.request('/auth/login', {method: 'POST', body: {password: 'fixture-old-password'}});
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  t.mock.method(f.repository, 'setMany', () => {throw new Error('private-storage-detail');});
  const response = await f.request('/auth/password', {method: 'POST', headers: {Cookie},
    body: {currentPassword: 'fixture-old-password', newPassword: 'fixture-new-password', confirmPassword: 'fixture-new-password'}});
  assert.equal(response.status, 500);
  assert.ok(!(await response.text()).includes('private-storage-detail'));
  assert.ok(auth.verifySettingsPassword('fixture-old-password'));
  const status = await f.request('/auth/status', {headers: {Cookie}});
  assert.deepEqual(await status.json(), {enabled: true, authenticated: true});
});

test('password creation works on an unprotected local workspace and wrong-current attempts are throttled', async t => {
  const f = await http(t);
  const payload = {currentPassword: '', newPassword: 'fixture-first-password', confirmPassword: 'fixture-first-password'};
  assert.equal((await f.request('/auth/password', {method: 'POST', body: payload})).status, 200);
  const login = await f.request('/auth/login', {method: 'POST', body: {password: payload.newPassword}});
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const throttle = require('../../utils/loginThrottle');
  t.after(() => throttle._resetForTests());
  for (let index = 0; index < throttle.getConfig().maxFailures; index++) {
    assert.equal((await f.request('/auth/password', {method: 'POST', headers: {Cookie},
      body: {...payload, currentPassword: 'wrong', newPassword: 'fixture-next-password', confirmPassword: 'fixture-next-password'}})).status, 400);
  }
  const blocked = await f.request('/auth/password', {method: 'POST', headers: {Cookie}, body: payload});
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers.get('retry-after'));
});

test('settings mutations reject cross-origin requests before changing configuration', async t => {
  const f = await http(t);
  const response = await f.request('', {method: 'PUT', body: {settings: {COS_BUCKET: 'fixture-next'}}, headers: {Origin: 'https://unrelated.invalid'}});
  assert.equal(response.status, 403);
  assert.equal(fs.existsSync(f.file), false);
  assert.equal(settingsStore.get('COS_BUCKET', ''), '');
});

test('HTTP storage errors are safe, honest failures and do not change the live cache', async t => {
  const f = await http(t, {COS_BUCKET: 'fixture-original'});
  t.mock.method(f.repository, 'setMany', () => {throw new Error('fixture-secret-like-storage-message');});
  // init stores the object itself, so this repository write failure is observed.
  const response = await f.request('', {method: 'PUT', body: {settings: {COS_BUCKET: 'fixture-next'}}});
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.ok(!body.error.includes('fixture-secret-like-storage-message'));
  assert.equal(settingsStore.get('COS_BUCKET'), 'fixture-original');
});

test('COS client refreshes after a saved credential change without making network requests', async t => {
  await fixture(t);
  const {getCosClient} = require('../../script/02_upload_cos');
  settingsStore.setMany({TENCENT_SECRET_ID: 'fixture-id-1', TENCENT_SECRET_KEY: 'fixture-key-1'});
  const first = getCosClient();
  assert.equal(getCosClient(), first);
  settingsStore.setMany({TENCENT_SECRET_ID: ' fixture-id-2 ', TENCENT_SECRET_KEY: ' fixture-key-2 '});
  const second = getCosClient();
  assert.notEqual(second, first);
  assert.equal(getCosClient(), second);
});

test('model checks use saved credentials on the original endpoint only and do not leak provider errors',async t=>{
  const f=await http(t);
  const api=express();api.use(express.json());
  let calls=0;
  api.get('/v1/models',(req,res)=>{
    calls++;
    if(req.headers.authorization!=='Bearer fixture-provider-secret')return res.sendStatus(401);
    res.json({data:[{id:'fixture-model',context_length:65536,top_provider:{max_completion_tokens:8192}}]});
  });
  api.post('/v1/chat/completions',(req,res)=>{
    calls++;
    if(req.body.model==='bad')return res.status(400).json({error:{message:'Invalid model name fixture-provider-secret'}});
    if(req.body.model==='empty')return res.json({choices:[{message:{content:''},finish_reason:'length'}],usage:{completion_tokens:512,completion_tokens_details:{reasoning_tokens:512}}});
    res.json({choices:[{message:{content:'OK'}}],usage:{prompt_tokens:8,completion_tokens:2,completion_tokens_details:{reasoning_tokens:0}}});
  });
  const server=await new Promise(resolve=>{const s=api.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>{server.closeAllConnections();server.close();});
  const source={...modelSource(),baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'};
  const model=source.models[0];
  model.limits={context:65536,output:8192,parallel:2,timeout:90,reasoning:'off'};
  saveSettings({modelSources:[source],taskBindings:{cutUnits:{sourceId:source.id,modelId:model.id}}});
  assert.deepEqual(getSettingsSnapshot().modelSources[0].models[0].limits,model.limits);
  source.apiKey='';
  const check=async(action,id=model.id)=> (await f.request('/model-check',{method:'POST',body:{source,action,model:{...model,id},capability:'text'}})).json();
  assert.equal((await check('connect')).success,true);
  assert.deepEqual((await check('list')).models[0].limits,{context:65536,output:8192});
  assert.deepEqual((await check('model')).usage,{input:8,output:2,reasoning:0});
  const bad=await check('model','bad');
  assert.equal(bad.success,false);
  assert.doesNotMatch(JSON.stringify(bad),/fixture-provider-secret/);
  assert.match((await check('model','empty')).message,/512/);
  source.baseUrl+='/other';
  assert.ok((await check('connect')).error);
  assert.equal(calls,5);
  const project={graph:{nodes:[{kind:'media',id:'src',data:{}},{kind:'script',id:'unit',data:{scriptKey:'cut_units',parameters:{}}}],edges:[{source:'src',target:'unit'}]}};
  const {preflight}=require('./model-checks');
  assert.deepEqual(preflight({},project,{}),[]);
  model.lastTest=bad;
  source.baseUrl=source.baseUrl.replace('/other','');
  saveSettings({modelSources:[source]});
  assert.equal(preflight({},project,{}).length,1);
  assert.equal(calls,5);
});

test('model limits enforce shared concurrency and single-hop same-source fallback',async()=>{
  const {run,outputBudget}=require('../../config/model-controls');
  const source={id:'fixture',modelId:'a',limits:{parallel:1,fallback:'b',output:200},models:[{id:'b',capabilities:['text']}]};
  let count=0,peak=0;
  await Promise.all([1,2,3].map(()=>run(source,'text',null,async()=>{
    peak=Math.max(peak,++count);await new Promise(resolve=>setImmediate(resolve));count--;
  })));
  assert.equal(peak,1);
  assert.equal(outputBudget(source,1000,'abc'),200);
  const seen=[];
  await run(source,'text',null,async m=>{seen.push(m.modelId);if(m.modelId==='a')throw Object.assign(Error('busy'),{status:429});});
  assert.deepEqual(seen,['a','b']);
});

test('model defaults apply to unset fields without replacing configured limits',()=>{
  const {effectiveLimits}=require('../../config/model-controls');
  assert.deepEqual(effectiveLimits(),{context:1000000,output:312000,parallel:20});
  assert.deepEqual(effectiveLimits({output:8192,parallel:3}),{context:1000000,output:8192,parallel:3});
  assert.equal(effectiveLimits({context:32768}).output,32767);
});

test('canvas model nodes share the default budget and respect explicit overrides',()=>{
  const {parameterSchema,parameterOverrides}=require('./parameters');
  const defaults=require('../../shared/model-defaults.json');
  for(const key of ['cut_units','cut_scan','cut_rank','cut_bounds','cut_edit']){
    const fields=Object.fromEntries(parameterSchema(key).map(f=>[f.key,f.default]));
    assert.deepEqual([fields.window,fields.concurrency,fields.outputLimit],[defaults.context,defaults.parallel,defaults.output]);
  }
  for(const key of ['llm','iterate_llm','batch_llm','vlm','refine_llm','html_layout']){
    assert.equal(parameterSchema(key).find(f=>f.key==='maxTokens').default,defaults.output);
  }
  assert.equal(parameterOverrides('llm',{maxTokens:8192}).AI_MAX_TOKENS,8192);
});
