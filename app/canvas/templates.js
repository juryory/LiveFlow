const modelDefaults = require('../../shared/model-defaults.json');
const {definitions, fail} = require('./graph');
const {promptPreview} = require('./parameters');

const templates = [{
  key: 'live_universal', label: '直播工作流 · 基础节点版',
  description: '一次识别，同步生成总结、两篇文章、分段信息图和智能选片清单，长图可选。',
  scriptCount: 20, optionalLongImage: true, optionalLongImageNodeCount: 3, defaultLongImage: require('../../config/runtime').runtime().local
}, {
  key: 'live_llm', label: '直播工作流 · 通用 LLM',
  description: '通用 LLM 与批量节点预接直播链路；提示词、附件和模型可逐节点调整，按原序合并多段结果。',
  scriptCount: 23, optionalLongImage: true
}, {
  key: 'live', label: '直播工作流',
  description: '沿用原版直播处理链路，生成字幕、文字稿、总结、文章、配图、时间轴与短视频打点。',
  scriptCount: 21, optionalLongImage: true
}, {
  key:"live_cut", label:"直播智能拆条", description:"口播识别、选题审核、精剪和分层 PR 导出", scriptCount:5
}];

function normalizeTemplateOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => key !== 'includeLongImage')
    || (options.includeLongImage !== undefined && typeof options.includeLongImage !== 'boolean')) {
    fail('直播模板选项无效');
  }
  return {includeLongImage: options.includeLongImage === true};
}

function withSectionPrompts(graph) {
  const target = graph.nodes.find(n => n.id === 'live-section-images');
  const {imagePrompt,defaultCopyPrompt} = require('./section-images');
  const {x,y} = target.position;
  target.position = {x:x+420,y};
  for (const [key,label,text,offset] of [
    ['copyPrompt','分段信息图 · HTML 文案提示词',defaultCopyPrompt,0],
    ['prompt','分段信息图 · AI 生图提示词',imagePrompt,400]
  ]) {
    const id = 'live-section-'+key;
    graph.nodes.push({id,kind:'script',position:{x,y:y+offset},data:{scriptKey:'text_input',label,parameters:{text,outputFormat:'md'}}});
    graph.edges.push({id:id+'-images',source:id,target:target.id,sourceHandle:'output',targetHandle:key});
  }
  return graph;
}

function buildTemplateGraph(key, options = {}, sourceAsset = null) {
  if (key === 'live_cut') {
    if (sourceAsset && sourceAsset.type !== 'video') fail('直播智能拆条需要视频素材');
    const nodes = ['cut_speech','cut_pick','cut_review','cut_plan','cut_export'].map((scriptKey,i)=>({
      id:scriptKey,kind:'script',position:{x:350+i*340,y:230},
      data:{scriptKey,label:definitions.get(scriptKey).label,parameters:scriptKey==='cut_pick'?{mode:'ai'}:{}}
    }));
    if(sourceAsset) nodes.unshift({id:'cut-source',kind:'media',position:{x:20,y:230},data:{assetId:sourceAsset.id,label:sourceAsset.name}});
    return {nodes,edges:nodes.slice(1).map((node,i)=>({id:'edge-'+node.id,source:nodes[i].id,target:node.id,sourceHandle:'output',targetHandle:'input'}))};
  }
  if (key === 'live_universal') {
    const normalized=normalizeTemplateOptions(options);
    return withSectionPrompts(require('./universal-template').buildUniversalLiveGraph({...normalized,includeLongImage:options.includeLongImage ?? templates.find(t=>t.key===key).defaultLongImage},sourceAsset));
  }
  if (key === 'live_llm') return buildLlmLiveGraph(options, sourceAsset);
  if (key !== 'live') fail('工作流模板不存在');
  const {includeLongImage} = normalizeTemplateOptions(options);
  const nodes = [], edges = [];
  const add = (id, scriptKey, x, y, label = definitions.get(scriptKey).label) => nodes.push({
    id, kind: 'script', position: {x, y},
    data: {scriptKey, label, parameters: scriptKey === 'short_subtitle' ? {maxChars: 16} : {}}
  });
  const connect = (source, target) => edges.push({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
  if (sourceAsset) nodes.push({id: 'live-source', kind: 'media', position: {x: 40, y: 680}, data: {assetId: sourceAsset.id, label: sourceAsset.name}});
  add('live-transcode', 'transcode', 390, 680);
  add('live-asr', 'asr', 740, 680);
  add('live-short-subtitle', 'short_subtitle', 1090, 0);
  add('live-split', 'split_srt', 1090, 680);
  add('live-merge-srt', 'merge_srt', 1440, 0);
  add('live-timeline', 'timeline', 1790, -340);
  add('live-clips', 'clips', 1790, 0);
  add('live-summary', 'summary_parts', 1440, 680);
  add('live-summary-merge', 'summary_merge', 1790, 680);
  add('live-full-transcript', 'full_transcript', 1440, 1360);
  add('live-article', 'article', 2140, 340);
  add('live-article-html', 'render_html', 2490, 340, '公众号文章 1 · 网页');
  add('live-article2', 'article2', 2140, 680);
  add('live-article2-html', 'render_html', 2490, 680, '公众号文章 2 · 网页');
  add('live-section-images', 'section_images', 2840, 680);
  connect('live-article2','live-section-images');
  add('live-cover', 'cover', 2490, 1020);
  add('live-image-article', 'image_article', 2140, 1360);
  add('live-image-cover', 'image_cover', 2490, 1360);
  if (includeLongImage) {
    add('live-html-article', 'html_article', 2490, 1700);
    add('live-long-image', 'long_image', 2840, 1700);
  }
  add('live-denoise', 'denoise', 740, 1700);
  if (sourceAsset) connect('live-source', 'live-transcode');
  connect('live-transcode', 'live-asr');
  connect('live-asr', 'live-short-subtitle');
  connect('live-asr', 'live-split');
  connect('live-split', 'live-merge-srt');
  connect('live-merge-srt', 'live-timeline');
  connect('live-merge-srt', 'live-clips');
  connect('live-split', 'live-summary');
  connect('live-summary', 'live-summary-merge');
  connect('live-split', 'live-full-transcript');
  connect('live-summary-merge', 'live-article');
  connect('live-article', 'live-article-html');
  connect('live-summary-merge', 'live-article2');
  connect('live-article2', 'live-article2-html');
  connect('live-article2', 'live-cover');
  connect('live-summary-merge', 'live-image-article');
  connect('live-image-article', 'live-image-cover');
  if (includeLongImage) {
    connect('live-article2', 'live-html-article');
    connect('live-html-article', 'live-long-image');
  }
  connect('live-transcode', 'live-denoise');
  return withSectionPrompts({nodes, edges});
}

function buildLlmLiveGraph(options = {}, sourceAsset = null) {
  const {includeLongImage} = normalizeTemplateOptions(options);
  const nodes = [], edges = [];
  const llmParameters = (promptKey, taskKey, batch = false) => {
    const prompt = promptPreview(promptKey)?.defaultPrompt || '';
    if (!prompt.trim() || prompt.length > 20000) fail('直播模板的提示词缺失或超过允许长度，请检查项目提示词文件');
    return {prompt, model: '', modelTask: taskKey, ...(batch ? {concurrency: modelDefaults.parallel} : {})};
  };
  const add = (id, scriptKey, column, row, label = definitions.get(scriptKey).label, parameters = {}) => nodes.push({
    id, kind: 'script', position: {x: 40 + column * 400, y: row * 400},
    data: {scriptKey, label, parameters}
  });
  const connect = (source, target) => edges.push({id: `${source}-${target}`, source, target, sourceHandle: 'output', targetHandle: 'input'});
  if (sourceAsset) nodes.push({id: 'live-source', kind: 'media', position: {x: 40, y: 1600}, data: {assetId: sourceAsset.id, label: sourceAsset.name}});
  // Recognition and source preparation occupy the left-hand columns.
  add('live-transcode', 'transcode', 1, 4);
  add('live-asr', 'asr', 2, 4);
  add('live-denoise', 'denoise', 2, 6, '音频降噪', {deepfilterSegmentSeconds: 30, deepfilterConcurrency: 2});
  add('live-short-subtitle', 'short_subtitle', 3, 0, '短视频逐字稿', {maxChars: 16});
  add('live-split', 'split_srt', 3, 4);
  add('live-merge-srt', 'merge_srt', 4, 2);
  add('live-full-transcript', 'full_transcript', 4, 6);
  // Batch model calls keep their explicit segment order through local merges.
  add('live-summary', 'batch_llm', 4, 4, '分段总结 · 批量 LLM', llmParameters('summary_parts', 'summary', true));
  add('live-summary-merge', 'merge_documents', 5, 4, '按序合并总结', {title: '完整总结', sectionHeadings: 'numbered', separator: 'rule'});
  const absoluteTimeInstruction = '输入时间均为整场绝对时间，勿从零重计；跳过开场2分钟指00:00:00–00:02:00（HH:MM:SS）；仅依据本段输出，不猜其他段。';
  add('live-timeline-parts', 'batch_llm', 5, 0, '时间轴 · 批量 LLM', {...llmParameters('timeline', 'timeline', true), text: absoluteTimeInstruction});
  add('live-timeline', 'merge_documents', 6, 0, '按序合并时间轴', {separator: 'line'});
  add('live-clips-parts', 'batch_llm', 5, 2, '短视频打点 · 批量 LLM', {...llmParameters('clips', 'clips', true), text: absoluteTimeInstruction});
  add('live-clips', 'merge_documents', 6, 2, '按序合并短视频打点', {title: '短视频打点', sectionHeadings: 'numbered', separator: 'rule'});
  // The right-hand columns retain the original articles, pages and artwork.
  add('live-article', 'llm', 6, 3, '公众号文章 1 · LLM', llmParameters('article', 'article'));
  add('live-article2', 'llm', 6, 4, '公众号文章 2 · LLM', llmParameters('article2', 'article2'));
  add('live-image-article', 'llm', 6, 6, '生图文章 · LLM', llmParameters('image_article', 'imageArticle'));
  add('live-article-html', 'render_html', 7, 3, '公众号文章 1 · 网页');
  add('live-article2-html', 'render_html', 7, 4, '公众号文章 2 · 网页');
  add('live-section-images', 'section_images', 8, 4);
  connect('live-article2','live-section-images');
  add('live-cover', 'cover', 7, 5);
  add('live-image-cover', 'image_cover', 7, 6);
  if (includeLongImage) {
    add('live-html-article', 'html_article', 7, 7);
    add('live-long-image', 'long_image', 8, 7);
  }
  if (sourceAsset) connect('live-source', 'live-transcode');
  for (const [source, target] of [
    ['transcode', 'asr'], ['transcode', 'denoise'], ['asr', 'short-subtitle'], ['asr', 'split'],
    ['split', 'merge-srt'], ['split', 'summary'], ['split', 'full-transcript'], ['summary', 'summary-merge'],
    ['merge-srt', 'timeline-parts'], ['timeline-parts', 'timeline'], ['merge-srt', 'clips-parts'], ['clips-parts', 'clips'],
    ['summary-merge', 'article'], ['summary-merge', 'article2'], ['summary-merge', 'image-article'],
    ['article', 'article-html'], ['article2', 'article2-html'], ['article2', 'cover'], ['image-article', 'image-cover']
  ]) connect(`live-${source}`, `live-${target}`);
  if (includeLongImage) {connect('live-article2', 'live-html-article');connect('live-html-article', 'live-long-image');}
  return withSectionPrompts({nodes, edges});
}

module.exports = {templates, normalizeTemplateOptions, buildTemplateGraph};
