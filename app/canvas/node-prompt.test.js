const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {promptPreview} = require('./parameters');
const {DEFAULT_LLM_PROMPT} = require('./ai-nodes');

test('canvas prompt previews match fixed execution templates and exclude non-model node settings', () => {
  const templates = {summary_parts:'分段总结提示词',article:'公众号文章提示词',article2:'公众号文章2提示词',image_article:'生图文章提示词',timeline:'时间轴提示词',clips:'短视频打点提示词',html_article:'HTML提示词',cover:'公众号配图提示词'};
  for (const [key, template] of Object.entries(templates)) {
    const preview = promptPreview(key);
    assert.equal(preview.template, template);
    assert.equal(preview.defaultPrompt, fs.readFileSync(path.join(__dirname,'..','..','agent',`${template}.md`),'utf8').replace(/^\uFEFF/,'').trim());
    assert.ok(preview.defaultPrompt.length > 0);
  }
  assert.equal(promptPreview('llm').defaultPrompt, DEFAULT_LLM_PROMPT);
  assert.equal(promptPreview('image_cover').defaultPrompt, require('../../script/10_gen_cover').IMAGE_ARTICLE_PROMPT_PREFIX);
  for (const key of ['asr','denoise','transcode','../../config/.env','constructor']) assert.equal(promptPreview(key), null);
});

test('node cards display the actual custom or inherited prompt and separate attachment names from instructions', async () => {
  const {nodePrompt, nodeAttachments} = await import('../../web/src/canvas/node-prompt.mjs');
  const script = {key:'article',promptPreview:promptPreview('article')};
  assert.equal(nodePrompt(script).text,promptPreview('article').defaultPrompt);
  assert.equal(nodePrompt(script,{prompt:'  只提炼材料中的风险  '}).text,'只提炼材料中的风险');
  assert.equal(nodePrompt(script,{prompt:'   '}).source,'模板 · 公众号文章提示词');
  const generic = nodePrompt({key:'llm',promptPreview:promptPreview('llm')},{text:'提炼五条要点'},['直播_识别字幕_v2.srt']);
  assert.equal(generic.userText,'提炼五条要点');
  assert.deepEqual(generic.attachments,['直播_识别字幕_v2.srt']);
  assert.equal(nodePrompt({key:'asr'}),null);
  const graph={nodes:[{id:'source',kind:'media',data:{assetId:'a'}},{id:'processed',kind:'script',data:{scriptKey:'summary_parts'}},{id:'target',kind:'script',data:{scriptKey:'article'}}],edges:[{source:'source',target:'target'},{source:'processed',target:'target'}]};
  const project={assets:[{id:'a',name:'原始字幕.srt'},{id:'b',name:'原始字幕_分段总结_v2.md'}],runtime:{processed:{outputs:[{id:'b',name:'output.md'}]}}};
  assert.deepEqual(nodeAttachments(graph.nodes[2],graph,project,{scripts:[]}),['原始字幕.srt','原始字幕_分段总结_v2.md']);
});

test('batch cards show planned or measured item counts and reference attachments without duplicate filenames', async () => {
  const {batchItemCount, nodeAttachments} = await import('../../web/src/canvas/node-prompt.mjs');
  const source = {id: 'split', kind: 'script', data: {scriptKey: 'split_document', parameters: {parts: 5}}};
  const node = {id: 'batch', kind: 'script', data: {scriptKey: 'batch_llm', attachmentAssetIds: ['a']}};
  const graph = {nodes: [source, node, {id: 'ref', kind: 'media', data: {assetId: 'a'}}], edges: [{source: 'split', target: 'batch'}, {source: 'ref', target: 'batch'}]};
  const project = {assets: [{id: 'a', name: '写作规范.txt'}], runtime: {}};
  assert.equal(batchItemCount(node, graph, project, {scripts: []}), 5);
  project.runtime.split = {status: 'completed', outputs: [{itemCount: 3, name: '分段集合'}]};
  assert.equal(batchItemCount(node, graph, project, {scripts: []}), 3);
  project.runtime.batch = {status: 'completed', progress: {total: 3}};
  source.data.parameters.parts = 7;
  project.runtime.split.status = project.runtime.batch.status = 'stale';
  assert.equal(batchItemCount(node, graph, project, {scripts: []}), 7);
  assert.deepEqual(nodeAttachments(node, graph, project, {scripts: []}), ['写作规范.txt', '分段集合']);
});
