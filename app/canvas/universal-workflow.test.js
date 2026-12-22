const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const {CanvasService} = require('./service');
const {executeScript} = require('./adapters');
const {normalizeGraph, executionPlan, definitions} = require('./graph');
const {buildTemplateGraph, templates} = require('./templates');
const {promptPreview} = require('./parameters');
const {settingsStore} = require('../../config/settingsStore');
const model = require('./universal-model');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT1cAAAAASUVORK5CYII=', 'base64');
const settings = {SETTINGS_SCHEMA_VERSION: '2', MODEL_SOURCES_JSON: '[]', TASK_MODEL_BINDINGS_JSON: '{}', AI_RETRY_COUNT: '1', AI_RETRY_DELAY: '0'};
const scoped = (operation, overrides = {}) => settingsStore.scopedRun({...settings, ...overrides}, operation);
const script = (id, scriptKey, parameters = {}, attachmentAssetIds) => ({id, kind: 'script', position: {x: 0, y: 0},
  data: {scriptKey, parameters, ...(attachmentAssetIds ? {attachmentAssetIds} : {})}});
const mediaNode = (id, asset) => ({id, kind: 'media', position: {x: 0, y: 0}, data: {assetId: asset.id}});
const edge = (source, target, sourceHandle = 'output', targetHandle = 'input') => ({id: `${source}-${sourceHandle}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle});

test.before(() => {
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-universal-workflow-'));
  t.after(() => {
    const absolute = path.resolve(root);
    assert.equal(path.dirname(absolute), path.resolve(os.tmpdir()));
    assert.match(path.basename(absolute), /^liveflow-universal-workflow-/);
    fs.rmSync(absolute, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), execute: executeScript});
  const project = service.createProject({name: '基础节点本地集成验收'});
  const upload = (name, contents) => {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, contents);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(contents)});
  };
  return {root, service, project, upload,
    update: graph => scoped(() => service.update(project.id, {graph, revision: service.get(project.id).revision})),
    run: (overrides = {}) => scoped(async () => {
      service.run(project.id);
      await service.active.get(project.id).promise;
      return service.get(project.id);
    }, overrides),
    text: asset => fs.readFileSync(service.resolvePath(project.id, asset.relativePath), 'utf8'),
    collection: asset => {
      const directory = service.resolvePath(project.id, asset.relativePath);
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
      return {...manifest, texts: manifest.items.map(item => fs.readFileSync(path.join(directory, item.file), 'utf8'))};
    }};
}
const output = (project, id, port = 'output') => project.runtime[id].outputs.find(asset => asset.outputPort === port);

test('every live template run-from plan includes connected inline sources without pulling in processing ancestors', () => scoped(() => {
  const source = {id: 'source', name: 'fixture.mp4', type: 'video', format: 'mp4', collection: false};
  for (const template of templates) for (const includeLongImage of [false, true]) {
    const graph = normalizeGraph(buildTemplateGraph(template.key, {includeLongImage}, source), [source]);
    for (const start of graph.nodes) {
      if (!graph.edges.some(edge => edge.source === start.id) && start.kind === 'media') continue;
      const plan = executionPlan(graph, undefined, start.id);
      for (const connection of graph.edges.filter(edge => plan.includes(edge.target))) {
        const upstream = graph.nodes.find(node => node.id === connection.source);
        if (upstream.data.scriptKey === 'text_input') {
          assert.ok(plan.includes(upstream.id), `${template.key}/${start.id} omits ${upstream.id}`);
          assert.ok(plan.indexOf(upstream.id) < plan.indexOf(connection.target));
        }
      }
    }
  }
}));

test('universal live shares one ASR with parallel article and continuous selection branches',()=>scoped(()=>{
  const source={id:'source',name:'fixture.mp4',type:'video',format:'mp4',collection:false};
  const graph=normalizeGraph(buildTemplateGraph('live_universal',{includeLongImage:false},source),[source]);
  const scripts=graph.nodes.filter(n=>n.kind==='script');
  assert.equal(templates[0].key,'live_universal');
  assert.equal(templates[0].scriptCount,20);
  assert.equal(scripts.length,20);
  assert.ok(scripts.every(n=>!definitions.get(n.data.scriptKey).legacy));
  assert.equal(scripts.filter(n=>n.data.scriptKey==='asr').length,1);
  const get=id=>scripts.find(n=>n.id==='live-'+id);
  assert.equal(get('asr').data.parameters.diarization,'yes');
  for(const id of ['split','units'])assert.ok(graph.edges.some(e=>e.source==='live-asr'&&e.target==='live-'+id&&e.sourceHandle==='output'));
  for(const [id,key] of [['summary','summary_parts'],['article','article'],['article2','article2']]){
    assert.equal(get('prompt-'+id).data.parameters.text,promptPreview(key).defaultPrompt);
    assert.ok(graph.edges.some(e=>e.source==='live-prompt-'+id&&e.targetHandle==='prompt'));
  }
  assert.equal(get('summary').data.parameters.concurrency,20);
  assert.equal(get('summary').data.parameters.mode,'independent');
  const plan=executionPlan(graph);
  assert.equal(plan.length,21);
  for(const e of graph.edges)assert.ok(plan.indexOf(e.source)<plan.indexOf(e.target));
  assert.ok(!graph.edges.some(e=>e.source==='live-board'));
  assert.throws(()=>executionPlan(normalizeGraph(buildTemplateGraph('live_universal'),[])),/缺少输入素材/);
  const long=normalizeGraph(buildTemplateGraph('live_universal',{includeLongImage:true},source),[source]);
  assert.equal(long.nodes.length,24);
  assert.equal(long.nodes.find(n=>n.id==='live-html-article').data.scriptKey,'html_layout');
}));

test('selection publishes without approval, preserves source and runs alongside article jobs',async t=>{
 const f=fixture(t),video=f.upload('test.mp4','media');
 t.mock.method(require('./universal-asr'),'preflightAsr',()=>{});
 const graph=buildTemplateGraph('live_universal',{includeLongImage:false},video);
 f.update(graph);
 const calls=[],saved=[];
 let boardDone;
 const board=new Promise(resolve=>{boardDone=resolve});
 f.service.execute=async args=>{
  const {key,workDir,inputs}=args;calls.push(key);
  if(key==='cut_board'){
    const result=await require('./smart-cut').execute({key,input:inputs.input,workDir,parameters:{}});
    boardDone();return result;
  }
  if(key==='split_srt')await Promise.race([board,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('board blocked')),2000);timer.unref()})]);
  if(key==='cut_units'||key==='cut_scan')saved.push(inputs.cutSource.id);
  const outputs=definitions.get(key).outputs.map(o=>{
   const file=path.join(workDir,o.id+'.'+o.format);
   if(o.collection)fs.mkdirSync(file,{recursive:true});
   else fs.writeFileSync(file,key==='cut_bounds'?JSON.stringify({kind:'continuous-picks',rows:[],sourceId:video.id}):'fixture');
   return {type:o.type,format:o.format,collection:!!o.collection,outputPort:o.id,path:file};
  });
  return {outputs};
 };
 const done=await f.run();
 assert.equal(done.run.status,'completed',JSON.stringify(done.run));
 assert.equal(calls.filter(x=>x==='asr').length,1);
 assert.deepEqual(saved,[video.id,video.id]);
 assert.equal(done.runtime['live-board'].reviewPending,undefined);
 assert.equal(done.runtime['live-article2'].status,'completed');
});

for (const mode of ['independent', 'sequence']) test(`real service executes five ordered ${mode} iterations, groups and extracts results, and forwards every input port`, async t => {
  const f = fixture(t);
  const seed = f.upload('seed.json', JSON.stringify({version: 1, kind: 'llm-context', messages: [{role: 'user', content: '已有用户材料'}, {role: 'assistant', content: '已有会话答案'}]}));
  const reference = f.upload('参考材料.md', 'legacy-reference-token');
  const csv = f.upload('术语表.csv', '术语,说明\n策略,csv-reference-token');
  const text = Array.from({length: 5}, (_, index) => `${index + 1}${'x'.repeat(99)}\n`).join('');
  const graph = {nodes: [script('source', 'text_input', {text, outputFormat: 'txt'}),
    script('prompt', 'text_input', {text: '分段系统指令：只处理当前段。', outputFormat: 'md'}),
    script('final-prompt', 'text_input', {text: '最终系统指令：完整汇总材料。', outputFormat: 'md'}),
    mediaNode('seed', seed), mediaNode('reference', reference), mediaNode('csv', csv),
    script('split', 'split_document', {parts: 5}),
    script('iterate', 'iterate_llm', {mode, concurrency: 5, contextMode: 'full', contextLimit: 24000, outputFormat: 'md'}),
    script('group', 'group_documents', {groupSize: 0, outputFormat: 'md', title: '整场汇总', separator: 'line', sectionHeadings: 'numbered'}),
    script('item', 'collection_item', {index: 1, outputFormat: 'md'}),
    script('final', 'llm', {prompt: '这个参数不得覆盖已连线的提示词', modelTask: 'article', contextMode: 'full'}, [reference.id])],
  edges: [edge('source', 'split'), edge('split', 'iterate'), edge('prompt', 'iterate', 'output', 'prompt'), edge('seed', 'iterate', 'output', 'context'),
    edge('iterate', 'group'), edge('group', 'item'), edge('item', 'final'), edge('final-prompt', 'final', 'output', 'prompt'),
    edge('iterate', 'final', 'context', 'context'), edge('reference', 'final', 'output', 'attachments'), edge('csv', 'final', 'output', 'attachments')]};
  f.update(graph);
  const calls = [], finished = [], pending = new Map();
  let active = 0, maximum = 0, finalCall;
  t.mock.method(model, 'invokeConversation', async args => {
    const system = args.messages[0].content;
    if (system.startsWith('最终系统指令')) {
      finalCall = structuredClone(args);
      return '# 最终正文\n\n所有分段已按原序汇总。';
    }
    const user = args.messages.at(-1).content;
    const index = Number(user.match(/【连接的文档材料】\n([1-5])/)[1]);
    calls.push({index, messages: structuredClone(args.messages)});
    active++; maximum = Math.max(maximum, active);
    if (mode === 'independent') await new Promise(resolve => {
      pending.set(index, resolve);
      if (pending.size === 5) queueMicrotask(() => {for (let item = 5; item >= 1; item--) pending.get(item)();});
    });
    active--; finished.push(index);
    return `# 结果 ${index}\n内容 ${index}`;
  });
  const completed = await f.run();
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(calls.length, 5);
  assert.equal(maximum, mode === 'independent' ? 5 : 1);
  assert.deepEqual(finished, mode === 'independent' ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5]);
  for (const call of calls) {
    assert.equal(call.messages[0].content, '分段系统指令：只处理当前段。');
    assert.match(call.messages[1].content, /已有用户材料/);
    const assistants = call.messages.filter(message => message.role === 'assistant').map(message => message.content);
    if (mode === 'independent') assert.deepEqual(assistants, ['已有会话答案']);
    else for (let index = 1; index < call.index; index++) assert.ok(assistants.includes(`# 结果 ${index}\n内容 ${index}`));
  }
  const result = output(completed, 'iterate'), context = output(completed, 'iterate', 'context');
  assert.notEqual(result.id, context.id);
  assert.equal(result.itemCount, 5);
  const collection = f.collection(result);
  assert.deepEqual(collection.items.map(item => item.index), [1, 2, 3, 4, 5]);
  assert.deepEqual(collection.items.map(item => item.sourceIndices), [[1], [2], [3], [4], [5]]);
  assert.deepEqual(collection.texts.map(text => text.trim()), [1, 2, 3, 4, 5].map(index => `# 结果 ${index}\n内容 ${index}`));
  const grouped = f.collection(output(completed, 'group'));
  assert.equal(grouped.items.length, 1);
  assert.deepEqual(grouped.items[0].sourceIndices, [1, 2, 3, 4, 5]);
  const extracted = f.text(output(completed, 'item'));
  for (let index = 1; index < 5; index++) assert.ok(extracted.indexOf(`# 结果 ${index}`) < extracted.indexOf(`# 结果 ${index + 1}`));
  assert.equal(finalCall.modelTask, 'article');
  assert.equal(finalCall.messages[0].content, '最终系统指令：完整汇总材料。');
  const finalUser = finalCall.messages.at(-1).content;
  assert.match(finalUser, /结果 1[\s\S]*结果 2[\s\S]*结果 3[\s\S]*结果 4[\s\S]*结果 5/);
  assert.equal((finalUser.match(/legacy-reference-token/g) || []).length, 1, 'wired and legacy references are deduplicated');
  assert.match(finalUser, /csv-reference-token/);
  const finalHistory = finalCall.messages.filter(message => message.role === 'assistant');
  assert.equal(finalHistory.length, mode === 'independent' ? 5 : 6);
  for (let index = 1; index <= 5; index++) assert.ok(finalHistory.some(message => message.content.includes(`# 结果 ${index}`)));
  const final = output(completed, 'final');
  assert.deepEqual(new Set(final.inputAssetIds), new Set([output(completed, 'item').id, output(completed, 'final-prompt').id, context.id, reference.id, csv.id]));
  assert.deepEqual(new Set(final.sourceAssetIds), new Set([output(completed, 'source').id, output(completed, 'prompt').id, output(completed, 'final-prompt').id, seed.id, reference.id, csv.id]));
  assert.deepEqual(new Set(final.inputSnapshots.map(item => item.id)), new Set(final.inputAssetIds));
  assert.equal(completed.runtime.iterate.progress.items.length, 5);
  assert.ok(completed.runtime.iterate.progress.items.every(item => item.status === 'completed'));
});

test('refine forwards each previous draft and conversation and stops at an explicit completion marker', async t => {
  const f = fixture(t), calls = [];
  f.update({nodes: [script('refine', 'refine_llm', {prompt: '迭代系统指令', text: '初始材料', maxRounds: 5, stopText: '[结束]', revisionPrompt: '修订指令'})], edges: []});
  t.mock.method(model, 'invokeConversation', async args => {calls.push(structuredClone(args));return calls.length === 2 ? '# 第二轮正文[结束]' : '# 第一轮正文';});
  const completed = await f.run();
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages.at(-1).content, /修订指令/);
  assert.match(calls[1].messages.at(-1).content, /第一轮正文/);
  assert.ok(calls[1].messages.some(message => message.role === 'assistant' && message.content === '# 第一轮正文'));
  assert.equal(f.text(output(completed, 'refine')), '# 第二轮正文[结束]');
  assert.equal(completed.runtime.refine.progress.completed, 2);
  assert.equal(completed.runtime.refine.progress.total, 2);
  assert.equal(completed.runtime.refine.progress.items.length, 2, 'unexecuted rounds must not remain queued after early completion');
});

test('refine respects the maximum round count when its completion marker never appears', async t => {
  const f = fixture(t); let count = 0;
  f.update({nodes: [script('refine', 'refine_llm', {prompt: '改进材料', maxRounds: 3, stopText: '[尚未完成]'})], edges: []});
  t.mock.method(model, 'invokeConversation', async () => `# 第 ${++count} 轮正文`);
  const completed = await f.run();
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(count, 3);
  assert.equal(f.text(output(completed, 'refine')), '# 第 3 轮正文');
  assert.equal(completed.runtime.refine.progress.completed, 3);
});

test('refine uses its advertised default completion marker when node parameters omit stopText', async t => {
  const f = fixture(t); let count = 0;
  f.update({nodes: [script('refine', 'refine_llm', {prompt: '达到要求时标记完成', maxRounds: 4})], edges: []});
  t.mock.method(model, 'invokeConversation', async () => {count++; return '# 已完成的正文[完成]';});
  const completed = await f.run();
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(count, 1);
});

test('an explicit empty refine stopText disables early stopping and runs through maxRounds', async t => {
  const f = fixture(t); let count = 0;
  f.update({nodes: [script('refine', 'refine_llm', {prompt: '继续改进正文', maxRounds: 2, stopText: ''})], edges: []});
  t.mock.method(model, 'invokeConversation', async () => {count++; return '# 正文[完成]';});
  const completed = await f.run();
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(count, 2);
});

test('real VLM adapter sends an actual tiny PNG through the provider protocol and records every input lineage', async t => {
  const f = fixture(t), image = f.upload('pixel.png', png), reference = f.upload('材料.csv', '字段,值\n主题,fixture-reference');
  f.update({nodes: [mediaNode('image', image), mediaNode('reference', reference),
    script('prompt', 'text_input', {text: '识别图片并结合参考材料。', outputFormat: 'md'}),
    script('vlm', 'vlm', {outputFormat: 'txt'})], edges: [edge('image', 'vlm'), edge('prompt', 'vlm', 'output', 'prompt'), edge('reference', 'vlm', 'output', 'attachments')]});
  const requests = [];
  t.mock.method(axios, 'post', async (url, body, options) => {
    requests.push({url, body, options});
    assert.equal(url, 'https://fixture.invalid/v1/chat/completions');
    assert.equal(body.messages[0].content, '识别图片并结合参考材料。');
    const content = body.messages.at(-1).content;
    assert.equal(content.find(part => part.type === 'image_url').image_url.url, `data:image/png;base64,${png.toString('base64')}`);
    assert.match(content.find(part => part.type === 'text').text, /fixture-reference/);
    return {data: {choices: [{message: {content: '图片与参考材料的本机模拟理解。'}}]}};
  });
  const sources = [{id: 'vision-fixture', name: 'Vision fixture', protocol: 'openai-compatible', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-only-not-real', models: [{id: 'fixture-vision', capabilities: ['text', 'vision']}]}];
  const completed = await f.run({MODEL_SOURCES_JSON: JSON.stringify(sources), TASK_MODEL_BINDINGS_JSON: JSON.stringify({summary: {sourceId: 'vision-fixture', modelId: 'fixture-vision'}})});
  assert.equal(completed.run.status, 'completed', completed.run.error);
  assert.equal(requests.length, 1);
  const document = output(completed, 'vlm');
  assert.equal(document.format, 'txt');
  assert.equal(f.text(document), '图片与参考材料的本机模拟理解。');
  assert.equal(output(completed, 'vlm', 'context').format, 'json');
  assert.deepEqual(new Set(document.inputAssetIds), new Set([image.id, reference.id, output(completed, 'prompt').id]));
  assert.deepEqual(new Set(document.sourceAssetIds), new Set([image.id, reference.id, output(completed, 'prompt').id]));
});
