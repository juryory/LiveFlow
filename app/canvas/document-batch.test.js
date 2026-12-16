const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {executeScript} = require('./adapters');
const {normalizeGraph, executionPlan} = require('./graph');
const {parameterSchema, parameterOverrides, normalizeParameters, promptPreview} = require('./parameters');
const {splitText, readCollection, batchLlm, mergeDocuments} = require('./document-batch');
const {requestCancel, clearCancel} = require('../../utils/cancellation');
const {settingsStore} = require('../../config/settingsStore');
const aiConfig = require('../../config/ai');
const logBus = require('../../utils/logBus');

test.before(() => {
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) logger[key] = () => {};
});
const script = (id, scriptKey, parameters = {}, attachmentAssetIds) => ({id, kind: 'script', position: {x: 100, y: 0},
  data: {scriptKey, parameters, ...(attachmentAssetIds ? {attachmentAssetIds} : {})}});
const edge = (source, target) => ({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-document-batch-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));assert.match(path.basename(root), /^liveflow-document-batch-/);
    fs.rmSync(root, {recursive: true, force: true});
  });
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads')});
  const project = service.createProject({name: '通用分段验收'});
  const upload = (name, content) => {
    const file = path.join(service.projectDir(project.id), 'assets', name);
    fs.mkdirSync(path.dirname(file), {recursive: true});fs.writeFileSync(file, content);
    return service.addFile(project.id, {path: file, originalname: name, size: Buffer.byteLength(content)});
  };
  const run = async start => {service.run(project.id, undefined, start);await service.active.get(project.id).promise;return service.get(project.id);};
  const update = graph => service.update(project.id, {graph, revision: service.get(project.id).revision});
  return {root, service, project, upload, run, update};
}

test('five segments execute concurrently out of order but merge by their recorded original indices with common attachments', async t => {
  const f = fixture(t);
  const source = f.upload('原始材料.md', Array.from({length: 5}, (_, index) => `${index + 1}${'x'.repeat(99)}\n`).join(''));
  const reference = f.upload('风格参考.md', '统一术语：以长期价值为主线。');
  f.update({nodes: [{id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId: source.id}},
    script('split', 'split_document', {parts: 5}), script('batch', 'batch_llm', {prompt: '逐段总结', text: '保留数字', concurrency: 5, temperature: .25}, [reference.id]),
    script('merge', 'merge_documents')], edges: [edge('source', 'split'), edge('split', 'batch'), edge('batch', 'merge')]});
  const finished = [], calls = [];let active = 0, maximum = 0;
  t.mock.method(aiConfig, 'invokeTaskText', async (task, prompt, content) => {
    const index = Number(content.match(/【连接的文档材料】\n([1-5])/)[1]);
    calls.push({task, prompt, content, temperature: settingsStore.get('AI_TEMPERATURE')});active++;maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, (6 - index) * 15));
    active--;finished.push(index);return `# 结果 ${index}\n内容 ${index}`;
  });
  const result = await f.run();
  assert.equal(result.run.status, 'completed');assert.equal(maximum, 5);assert.deepEqual(finished, [5, 4, 3, 2, 1]);
  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.equal(call.task, 'summary');assert.equal(call.prompt, '逐段总结');assert.equal(Number(call.temperature), .25);
    assert.match(call.content, /保留数字/);assert.match(call.content, /【附件 1：风格参考.md】\n统一术语/);
  }
  const split = result.runtime.split.outputs[0], batch = result.runtime.batch.outputs[0], merged = result.runtime.merge.outputs[0];
  assert.equal(split.itemCount, 5);assert.equal(batch.itemCount, 5);
  assert.equal(fs.readFileSync(f.service.resolvePath(result.id, merged.relativePath), 'utf8'),
    Array.from({length: 5}, (_, index) => `# 结果 ${index + 1}\n内容 ${index + 1}`).join('\n\n'));
  const manifest = JSON.parse(fs.readFileSync(path.join(f.service.resolvePath(result.id, batch.relativePath), 'manifest.json')));
  assert.deepEqual(manifest.items.map(item => item.index), [1, 2, 3, 4, 5]);
  assert.deepEqual(batch.inputAssetIds, [split.id, reference.id]);
  assert.deepEqual(new Set(batch.sourceAssetIds), new Set([source.id, reference.id]));
  assert.deepEqual(new Set(merged.sourceAssetIds), new Set([source.id, reference.id]));
  assert.equal(result.runtime.batch.progress.items.length, 5);
  assert.ok(result.runtime.batch.progress.items.every(item => item.status === 'completed'));
});

test('splitting preserves Unicode and content and prefers paragraph boundaries without empty model calls', () => {
  const text = '  😀第一段\n\n第二段很长。\n第三段\n\n第四段。  ';
  const parts = splitText(text, 5);
  assert.equal(parts.join(''), text);assert.ok(parts.every(piece => piece.trim()));
  assert.ok(parts.every(piece => !/[\uD800-\uDBFF]$/.test(piece)), 'never split a surrogate pair');
  assert.equal(splitText('x', 5).length, 1);
  assert.throws(() => splitText('  ', 5), /没有可拆分/);
  assert.throws(() => splitText('abcdef', 101), /1 至 100/);
});

test('generic LLM can run from attachments alone and attachment edits or deletions invalidate its consumers', async t => {
  const f = fixture(t), attachment = f.upload('参考.txt', '附件内容');
  f.update({nodes: [script('llm', 'llm', {}, [attachment.id])], edges: []});
  const requests = [];
  t.mock.method(require('./universal-model'), 'invokeConversation', async ({messages}) => {requests.push({prompt:messages[0].content,content:messages.at(-1).content});return '# 输出';});
  const completed = await f.run('llm');
  assert.equal(completed.run.status, 'completed');assert.match(requests[0].content, /【附件 1：参考.txt】\n附件内容/);
  assert.equal(requests[0].prompt, promptPreview('llm').defaultPrompt);
  assert.deepEqual(completed.runtime.llm.outputs[0].inputAssetIds, [attachment.id]);
  assert.equal(completed.runtime.llm.outputs[0].origin, 'generated');
  f.service.editText(completed.id, attachment.id, '新附件内容');
  assert.equal(f.service.get(completed.id).runtime.llm.status, 'stale');
  const again = await f.run('llm');assert.equal(again.run.status, 'completed');assert.match(requests[1].content, /新附件内容/);
  const deleted = f.service.deleteAsset(completed.id, attachment.id, {revision: f.service.get(completed.id).revision});
  assert.deepEqual(deleted.graph.nodes[0].data.attachmentAssetIds, []);assert.equal(deleted.graph.nodes[0].data.attachmentMissing, true);
  assert.equal(deleted.runtime.llm.status, 'stale');
  assert.throws(() => f.service.run(completed.id, undefined, 'llm'), /附件已删除/);
  assert.equal(requests.length, 2);
});

test('attachment graph validation rejects foreign, duplicate, collection and non-document references before execution', t => {
  const f = fixture(t), reference = f.upload('参考.md', '内容'), image = f.upload('图片.png', 'image fixture');
  const assets = [...f.service.get(f.project.id).assets, {...reference, id: 'collection', collection: true}];
  const graph = ids => ({nodes: [script('llm', 'llm', {prompt: 'test'}, ids)], edges: []});
  for (const ids of [['foreign'], [reference.id, reference.id], [image.id], ['collection'], Array.from({length: 11}, () => reference.id)]) {
    assert.throws(() => normalizeGraph(graph(ids), assets), /附件/);
  }
  assert.throws(() => normalizeGraph({nodes: [script('wrong', 'transcode', {}, [reference.id])], edges: []}, assets), /附件/);
  const valid = normalizeGraph(graph([reference.id]), assets);
  assert.deepEqual(executionPlan(valid), ['llm']);
  fs.unlinkSync(f.service.resolvePath(f.project.id, reference.relativePath));
  f.update(graph([reference.id]));
  assert.throws(() => f.service.run(f.project.id, undefined, 'llm'), /附件文件不存在/);
  assert.equal(f.service.active.has(f.project.id), false);
});

test('manifest order is authoritative and malicious, duplicate or symlinked members are rejected', async t => {
  const f = fixture(t), root = path.join(f.root, 'parts');fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'one.md'), 'ONE');fs.writeFileSync(path.join(root, 'two.md'), 'TWO');
  const write = items => fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({version: 1, items}));
  write([{index: 2, file: 'two.md'}, {index: 1, file: 'one.md'}]);
  const merged = path.join(f.root, 'merged.md');
  await mergeDocuments({input: {path: root}, outputPath: merged});assert.equal(fs.readFileSync(merged, 'utf8'), 'ONE\n\nTWO');
  for (const items of [[{index: 1, file: '../outside.txt'}], [{index: 1, file: 'one.md'}, {index: 1, file: 'two.md'}], [{index: 1, file: 'one.md'}, {index: 2, file: 'one.md'}], [{index: 1, file: 'missing.md'}]]) {
    write(items);await assert.rejects(readCollection({path: root}));
  }
  const outside = path.join(f.root, 'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside, 'private.md'), 'private');
  const link = path.join(f.root, 'linked');
  try {fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');}
  catch (error) {if (['EPERM', 'EACCES'].includes(error.code)) return;throw error;}
  await assert.rejects(readCollection({path: link}), /符号链接/);
});

test('legacy collections consume their declared format once and keep natural numeric order', async t => {
  const f = fixture(t), parts = path.join(f.root, 'legacy');fs.mkdirSync(parts);
  for (const number of [10, 2, 1]) {
    fs.writeFileSync(path.join(parts, `part${number}.srt`), `字幕${number}`);
    fs.writeFileSync(path.join(parts, `part${number}.txt`), `配套文本${number}`);
  }
  const files = await readCollection({path: parts, format: 'srt'});
  assert.deepEqual(files.map(item => item.file), ['part1.srt', 'part2.srt', 'part10.srt']);
});

test('batch failure and cancellation stop pulling queued items and never write a success manifest', async t => {
  const f = fixture(t), parts = path.join(f.root, 'parts'), failedOutput = path.join(f.root, 'failed'), cancelledOutput = path.join(f.root, 'cancelled');
  for (const directory of [parts, failedOutput, cancelledOutput]) fs.mkdirSync(directory);
  for (let index = 1; index <= 5; index++) fs.writeFileSync(path.join(parts, `part-${index}.txt`), String(index));
  const started = [];
  await assert.rejects(batchLlm({input: {path: parts}, outputPath: failedOutput, parameters: {concurrency: 2}, execute: async args => {
    const index = Number(fs.readFileSync(args.input.path, 'utf8'));started.push(index);
    await new Promise(resolve => setTimeout(resolve, index === 1 ? 5 : 15));
    if (index === 1) throw new Error('model fixture failure');
    fs.writeFileSync(args.outputPath, 'completed active item');
  }}), /model fixture failure/);
  assert.deepEqual(started, [1, 2]);assert.equal(fs.existsSync(path.join(failedOutput, 'manifest.json')), false);
  const taskId = 'cancel-batch-fixture';let count = 0;
  try {
    await assert.rejects(batchLlm({input: {path: parts}, outputPath: cancelledOutput, parameters: {concurrency: 1}, taskId,
      execute: async () => {count++;requestCancel(taskId);}}), error => error.cancelled === true);
    assert.equal(count, 1);assert.equal(fs.existsSync(path.join(cancelledOutput, 'manifest.json')), false);
  } finally {clearCancel(taskId);}
});

test('new node and DeepFilterNet parameters are validated and scoped and cover prompts accept local overrides', () => {
  assert.equal(parameterSchema('split_document')[0].default, 5);
  assert.equal(parameterSchema('batch_llm').find(field => field.key === 'concurrency').default, 20);
  assert.throws(() => normalizeParameters('split_document', {parts: 0}), /1 至 100/);
  assert.throws(() => normalizeParameters('batch_llm', {concurrency: 21}), /1 至 20/);
  assert.equal(promptPreview('batch_llm').defaultPrompt, promptPreview('llm').defaultPrompt);
  const parameters = normalizeParameters('denoise', {deepfilterSegmentSeconds: 5, deepfilterConcurrency: 3});
  assert.deepEqual(parameterOverrides('denoise', parameters), {DEEPFILTER_SEGMENT_SECONDS: 5, DEEPFILTER_CHUNKS: 3});
  assert.throws(() => normalizeParameters('denoise', {deepfilterSegmentSeconds: 4}), /5 至 300/);
  const {buildImageArticlePrompt} = require('../../script/10_gen_cover');
  assert.equal(settingsStore.scopedRun({CANVAS_NODE_PROMPT: '自定义图片前缀'}, () => buildImageArticlePrompt('文章材料')), '自定义图片前缀\n\n文章材料');
  assert.equal(normalizeParameters('cover', {prompt: '财经封面'}).prompt, '财经封面');
  assert.equal(normalizeParameters('image_cover', {prompt: '另一个前缀'}).prompt, '另一个前缀');
});
