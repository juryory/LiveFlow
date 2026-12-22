const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {CanvasService} = require('./service');
const {normalizeGraph} = require('./graph');
const {createArchivePlan} = require('./archive-service');
let buildFileFolders;
test.before(async () => ({buildFileFolders} = await import('../../shared/file-organization.mjs')));

const script = (id, key, extra = {}) => ({id, kind: 'script', position: {x: 0, y: 0}, data: {scriptKey: key, parameters: {}, ...extra}});
const edge = (source, target, targetHandle = 'input') => ({id: `${source}-${target}-${targetHandle}`, source, target, sourceHandle: 'output', targetHandle});

test('file folders use original media, omit references and file prompt snapshots under the media process directory', () => {
  const original = (id, name, type, format) => ({id, name, type, format, origin: 'import'});
  const generated = (id, producer, roots, port = 'output') => ({id, name: `${id}.txt`, type: 'document', format: 'txt',
    lineageVersion: 1, origin: 'generated', inputAssetIds: roots, sourceAssetIds: roots, sourceLineage: 'recorded',
    runId: 'run', producerNodeId: producer, outputPort: port});
  const audio = original('audio', 'recording.wav', 'audio', 'wav'), html = original('style', 'reference.html', 'webpage', 'html');
  const prompt = {...generated('prompt-file', 'prompt', []), origin: 'inline', sourceAssetIds: ['prompt-file']};
  const srt = generated('srt', 'asr', ['audio']), text = generated('text', 'asr', ['audio'], 'text');
  const article = generated('article', 'writer', ['audio', 'prompt-file', 'style']);
  const context = generated('context', 'writer', ['audio', 'prompt-file', 'style'], 'context');
  const graph = {nodes: [script('asr', 'asr'), script('prompt', 'text_input'), script('writer', 'llm'),
    {id: 'source', kind: 'media', data: {assetId: 'audio'}}, {id: 'reference', kind: 'media', data: {assetId: 'style'}}],
    edges: [edge('source', 'asr'), edge('asr', 'writer'), edge('prompt', 'writer', 'prompt'), edge('reference', 'writer', 'attachments')]};
  const project = {assets: [audio, html, prompt, srt, text, article, context], graph, runtime: {
    asr: {status: 'completed', outputs: [srt, text]}, writer: {status: 'completed', outputs: [article, context]}, prompt: {status: 'completed', outputs: [prompt]}}};
  const before = JSON.stringify(project), index = buildFileFolders(project);
  assert.equal(index.folders.length, 1);
  const folder = index.folders[0];assert.equal(folder.id, 'source:audio');
  assert.deepEqual(new Set(folder.rootDirectory.assets.map(asset => asset.id)), new Set(['audio', 'article']));
  assert.deepEqual(new Set(folder.processDirectory.assets.map(asset => asset.id)), new Set(['prompt-file', 'srt', 'text', 'context']));
  assert.equal(index.assets.some(asset => asset.id === 'style'), false);
  assert.ok(index.referenceIds.has('style'), 'the library can hide the same reference without deleting its record');
  assert.equal(JSON.stringify(project), before);
  graph.nodes.find(node => node.id === 'asr').data.outputDirectories = {output: 'root'};
  assert.ok(buildFileFolders(project).folders[0].rootDirectory.assets.some(asset => asset.id === 'srt'));
  assert.ok(buildFileFolders(project).folders[0].processDirectory.assets.some(asset => asset.id === 'text'));
});

test('node output placement persists, reorganizes existing files without stale results, and matches ZIP paths', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-file-organization-'));
  t.after(() => {assert.equal(path.dirname(root), path.resolve(os.tmpdir()));fs.rmSync(root, {recursive: true, force: true});});
  const service = new CanvasService({dataDir: path.join(root, 'data'), uploadDir: path.join(root, 'uploads'), execute: async args => {
    const output = path.join(args.workDir, 'output.txt'), context = path.join(args.workDir, 'context.json');
    fs.writeFileSync(output, 'Deliverable');fs.writeFileSync(context, '{}');
    return {outputs: [{path: output, type: 'document', format: 'txt'}, {path: context, type: 'document', format: 'json', outputPort: 'context'}]};
  }});
  const project = service.createProject({name: 'Files'});
  const file = path.join(service.projectDir(project.id), 'assets', 'source.txt');fs.mkdirSync(path.dirname(file), {recursive: true});fs.writeFileSync(file, 'Source');
  const source = service.addFile(project.id, {path: file, originalname: 'source.txt', size: 6});
  const graph = {nodes: [{id: 'source', kind: 'media', position: {x: 0, y: 0}, data: {assetId: source.id}}, script('writer', 'llm')], edges: [edge('source', 'writer')]};
  service.update(project.id, {revision: service.get(project.id).revision, graph});
  service.run(project.id);await service.active.get(project.id).promise;
  const completed = service.get(project.id), ids = completed.runtime.writer.outputs.map(asset => asset.id);
  assert.deepEqual(completed.runtime.writer.outputs.map(asset => asset.fileDirectory), ['root', 'process']);
  graph.nodes[1].data.outputDirectories = {output: 'process', context: 'root'};
  const updated = service.update(project.id, {revision: completed.revision, graph});
  assert.equal(updated.runtime.writer.status, 'completed');
  assert.deepEqual(updated.runtime.writer.outputs.map(asset => asset.id), ids);
  const folder = buildFileFolders(updated).folders[0];
  assert.deepEqual(folder.processDirectory.assets.map(asset => asset.id), [ids[0]]);
  assert.ok(folder.rootDirectory.assets.some(asset => asset.id === ids[1]));
  const plan = await createArchivePlan(service, project.id);
  assert.ok(plan.entries.some(entry => entry.name.includes('/过程文件/') && entry.name.endsWith('.txt')));
  assert.ok(plan.entries.some(entry => !entry.name.includes('/过程文件/') && entry.name.endsWith('.json')));
  const processPlan = await createArchivePlan(service, project.id, {folderId: folder.id, directory: 'process'});
  assert.equal(processPlan.fileCount, 1);
  assert.throws(() => normalizeGraph({...graph, nodes: [graph.nodes[0], {...graph.nodes[1], data: {...graph.nodes[1].data, outputDirectories: {output: '../escape'}}}]}, updated.assets), /存放位置/);
  assert.throws(() => normalizeGraph({...graph, nodes: [graph.nodes[0], {...graph.nodes[1], data: {...graph.nodes[1].data, outputDirectories: {missing: 'root'}}}]}, updated.assets), /存放位置/);
  const withoutNode = service.update(project.id, {revision: updated.revision, graph: {nodes: [graph.nodes[0]], edges: []}});
  assert.equal(buildFileFolders(withoutNode).assetDirectory(withoutNode.assets.find(asset => asset.id === ids[0])), 'process');
});

test('a new upload with the same name cannot move older outputs or prompt snapshots when rewired',()=>{
  const upload = (id,createdAt)=>({id,name:'A.MP4',origin:'import',type:'video',createdAt});
  const old=upload('old','2026-12-15T16:03:59Z'), current=upload('new','2026-12-15T16:04:00Z');
  const prompt={id:'p',name:'prompt.txt',producerNodeId:'prompt',origin:'inline',lineageVersion:1,sourceAssetIds:['p'],inputAssetIds:[]};
  const outputs=['v1','v2'].map(id=>({id,name:id+'.txt',origin:'generated',producerNodeId:'writer',lineageVersion:1,
    sourceLineage:'recorded',sourceAssetIds:['old','p'],inputAssetIds:['old','p'],createdAt:'2026-12-16T03:00:00Z'}));
  const graph={nodes:[script('prompt','text_input'),script('writer','llm'),{id:'src',kind:'media',data:{assetId:'new'}}],
    edges:[edge('src','writer'),edge('prompt','writer','prompt')]};
  const index=buildFileFolders({assets:[old,current,prompt,...outputs],graph});
  const folder=index.folders.find(f=>f.id==='source:old');
  assert.equal(folder.name,'20261216_0003_A.MP4');
  assert.deepEqual(folder.assets.map(a=>a.id).sort(),['old','p','v1','v2']);
  assert.equal(index.folders.find(f=>f.id==='source:new').assets.length,1);
});

test('COS upload names use Shanghai time and keep an existing timestamp',async()=>{
  const {uploadName}=await import('../../shared/file-organization.mjs');
  const name=uploadName('录制.mp4',Date.parse('2026-12-15T16:03:59Z'));
  assert.equal(name,'20261216_0003_录制.mp4');
  assert.equal(uploadName(name,Date.now()),name);
});
