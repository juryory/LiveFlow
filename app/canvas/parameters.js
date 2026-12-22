const modelDefaults = require('../../shared/model-defaults.json');
const {settingsStore} = require('../../config/settingsStore');
const {IMAGE_SIZE_PRESETS, normalizeImageSize} = require('../../config/imageSize');
const {modelOptions, modelOverrides} = require('./ai-models');
const {DEFAULT_LLM_PROMPT} = require('./ai-nodes');
const aiConfig = require('../../config/ai');
const fs = require('fs');
const path = require('path');

const PROMPT_TEMPLATES = Object.freeze({
  summary_parts: '分段总结提示词', article: '公众号文章提示词', article2: '公众号文章2提示词',
  image_article: '生图文章提示词', timeline: '时间轴提示词', clips: '短视频打点提示词',
  html_article: 'HTML提示词', cover: '公众号配图提示词'
});
// Only these fixed project templates are exposed. No request-supplied path or
// settings credential is read to render a node's prompt preview.
function promptPreview(key) {
  const common = {label: '提示词', attachmentLabel: '连接的文档作为材料输入'};
  if (key === 'html_layout') return {...promptPreview('html_article'),label:'系统指令'};
  if (['llm', 'batch_llm', 'iterate_llm', 'refine_llm', 'vlm'].includes(key)) return {...common, defaultPrompt: DEFAULT_LLM_PROMPT, label: '系统指令'};
  if (key === 'generate_image') return {...common, defaultPrompt: '', label: '图片描述', attachmentLabel: '连接的文档会追加到图片描述'};
  if (key === 'image_cover') return {...common, defaultPrompt: '图片比例9:21，红白配色', label: '图片提示词前缀', attachmentLabel: '连接的生图文章会追加到提示词'};
  const template = Object.hasOwn(PROMPT_TEMPLATES, key) ? PROMPT_TEMPLATES[key] : null;
  if (!template) return null;
  let defaultPrompt = '';
  try {defaultPrompt = fs.readFileSync(path.join(__dirname, '..', '..', 'agent', `${template}.md`), 'utf8').replace(/^\uFEFF/, '').trim();} catch (_) {}
  return {...common, defaultPrompt, template, ...(key === 'html_article' ? {referenceLabel: '同时使用项目内置 HTML 风格参考网页'} : {})};
}

const TEXT_AI = new Set(['summary_parts', 'article', 'article2', 'image_article', 'timeline', 'clips', 'html_article']);
const BATCH_AI = new Set(['summary_parts', 'timeline', 'clips']);

function invalid(message) { throw Object.assign(new Error(message), {status: 400}); }
function numeric(key, label, setting, fallback, min, max, step = 1, help) {
  const configured = ['maxTokens','concurrency'].includes(key) ? fallback : Number(settingsStore.get(setting, fallback));
  const valid = Number.isFinite(configured) && configured >= min && configured <= max && (step !== 1 || Number.isInteger(configured));
  return {key, label, type: 'number', default: valid ? configured : fallback, min, max, step, ...(help ? {help} : {})};
}

function parameterSchema(key) {
  if (key === 'section_images') return [
    {key:'engine', label:'出图方式', type:'select', default:'html', options:[
      {value:'html',label:'HTML 出图'}, {value:'ai',label:'AI 生图'}
    ], help:'HTML 每节调用文本模型并本地排版，文案格式错误时重试一次。AI 每节直接调用生图模型。均导出 1242 × 1656 PNG。'},
    {...parameterSchema('llm').find(f => f.key === 'model'), key:'textModel', help:'默认沿用分段总结模型。'},
    {...parameterSchema('generate_image')[0], key:'imageModel'},
    {key:'concurrency',label:'并行出图数',type:'number',default:10,min:1,max:20,step:1,help:'同时处理的章节上限，按原文章节顺序编号。'},
    {key:'copyPrompt',label:'HTML 文案提炼提示词',type:'textarea',maxLength:20000,default:require('./section-images').defaultCopyPrompt,
      outputRules:require('./section-images').copyFormat,
      help:'可修改内容侧重、语气和总结要求。系统自动附加章节原文与排版所需的 JSON 格式，字体和配色由模板控制。清空后恢复默认。'},
    {key:'prompt',label:'AI 生图提示词',type:'textarea',maxLength:20000,default:require('./section-images').imagePrompt},
    {key:'reuseArticle',label:'上游文章待更新时',type:'select',default:'no',options:[
      {value:'no',label:'要求先更新文章'}, {value:'yes',label:'使用已有文章出图'}
    ],help:'从此节点运行时可使用上次保留的文章，内容可能未反映近期修改。完整运行工作流仍会重新生成文章。'},
    {key:'section',label:'仅生成第几节',type:'number',default:0,min:0,max:100,step:1,help:'0 表示全部，按原文二级标题顺序从 1 开始计数。'}
  ];
  if(key.startsWith('cut_'))return require('./smart-cut').schema(key,()=>parameterSchema('llm'));
  if (key === 'html_layout') return [...parameterSchema('llm').filter(field=>field.key!=='outputFormat').map(field=>field.key==='modelTask'?{...field,default:'htmlArticle'}:field.key==='prompt'?{...field,default:promptPreview('html_article').defaultPrompt,placeholder:promptPreview('html_article').defaultPrompt}:field),
    {key:'useReference',label:'内置长图风格参考',type:'select',default:'yes',options:[{value:'yes',label:'沿用原版参考网页'},{value:'no',label:'不使用内置参考'}],help:'保留项目内置HTML参考网页的结构与CSS，与文章一起交给模型排版。'}];
  if (['llm', 'batch_llm', 'iterate_llm', 'refine_llm', 'vlm'].includes(key)) {
    const fields = [
    {key: 'modelTask', label: '沿用任务配置', type: 'select', default: 'summary', options: aiConfig.TASK_DEFINITIONS.filter(task => task.capability === 'text').map(task => ({value: task.key, label: task.label})), help: '未指定单独模型时，实时沿用此任务在系统设置中的模型和推理模式。'},
    {key: 'model', label: '文本模型', type: 'select', default: '', options: [{value: '', label: '沿用所选任务绑定'}, ...modelOptions('text')], help: '仅列出已有配置中支持文本生成的模型。'},
    {key: 'prompt', label: '系统指令', type: 'textarea', default: DEFAULT_LLM_PROMPT, placeholder: DEFAULT_LLM_PROMPT, maxLength: 20000, help: '留空使用通用文本助手；填写后仅对当前节点生效。'},
    {key: 'text', label: '用户输入', type: 'textarea', default: '', placeholder: '例如：将以下材料整理为五条要点，并列出需要核实的信息。', maxLength: 200000, help: '可直接输入任务或材料；连接文档时会与文档内容一起发送。'},
    numeric('temperature', '生成温度', 'AI_TEMPERATURE', 0.7, 0, 2, 0.1),
    numeric('topP', 'Top-P', 'AI_TOP_P', 0.8, 0, 1, 0.05),
    numeric('maxTokens', '最大输出 Token', 'AI_MAX_TOKENS', modelDefaults.output, 256, 1000000),
    ...(key === 'batch_llm' ? [{key: 'concurrency', label: '并发处理数', type: 'number', default: modelDefaults.parallel, min: 1, max: 20, step: 1, help: '同时处理的分段数；结果始终按原始段序保存。'}] : [])
    ];
    if (key === 'vlm') fields[1] = {...fields[1], label:'多模态模型',options:[{value:'',label:'沿用所选任务绑定（需支持媒体理解）'},...require('./ai-models').multimodalModelOptions()]};
    return key === 'batch_llm' ? fields : require('./universal-parameters').universalSchema(key, fields);
  }
  let universal = require('./universal-parameters').universalSchema(key);
  if (key === 'asr' && !require('../../config/runtime').runtime().local && universal) {
    universal = universal.filter(field => !['device', 'computeType'].includes(field.key)).map(field => {
      if (field.key === 'language') return {...field, help:'阿里云识别的语言提示，可留空。'};
      if (field.key === 'hotwords') return {...field, help:'腾讯云热词格式为「词语|权重」，每行一个词语。'};
      if (field.key !== 'provider') return field;
      return {...field, default: field.default === 'local' ? 'tencent' : field.default,
        options: field.options.filter(option => option.value !== 'local'), help:'音频由服务器上传至云端识别服务。'};
    });
  }
  if (universal) return universal;
  if (key === 'split_document') return [{key: 'parts', label: '拆分份数', type: 'number', default: 5, min: 1, max: 100, step: 1, help: '按字符数量均分，优先沿段落边界切分；短文实际份数不超过字符数。'}];
  if (key === 'merge_documents') return [
    {key: 'separator', label: '分段分隔方式', type: 'select', default: 'paragraph', options: [
      {value: 'paragraph', label: '空行分段'}, {value: 'line', label: '单行换行'}, {value: 'rule', label: '分隔线'}]},
    {key: 'title', label: '合并文档标题', type: 'textarea', default: '', maxLength: 200, help: '可选，填写后作为 Markdown 一级标题。'},
    {key: 'sectionHeadings', label: '分段标题', type: 'select', default: 'none', options: [
      {value: 'none', label: '不添加'}, {value: 'numbered', label: '第 N 部分'}]}
  ];
  if (key === 'generate_image') {
    const size = normalizeImageSize(settingsStore.get('IMAGE_SIZE_COVER', '1024x1024'));
    return [
      {key: 'model', label: '图片模型', type: 'select', default: '', options: [{value: '', label: '系统默认（沿用配图生成绑定）'}, ...modelOptions('image')], help: '仅列出已有配置中支持图片生成的模型。'},
      {key: 'prompt', label: '图片描述', type: 'textarea', default: '', placeholder: '例如：红白配色的财经资讯封面，画面简洁，主体为抽象城市天际线。', maxLength: 20000, help: '直接描述需要生成的图片；连接文档时将文档作为附加提示内容。'},
      {key: 'imageSize', label: '图片尺寸', type: 'select', default: size, options: [...new Set([...IMAGE_SIZE_PRESETS, size])].map(value => ({value, label: value === 'auto' ? '由模型决定' : value})), help: '实际可用尺寸以所选模型为准。'},
      numeric('retryCount', '最多尝试次数', 'AI_RETRY_COUNT', 3, 1, 5)
    ];
  }
  if (key === 'split_srt') return [
    numeric('segmentMinutes', '每段时长（分钟）', 'SRT_SEGMENT_MINUTES', 20, 1, 240),
    numeric('overlapMinutes', '前后重叠（分钟）', 'SRT_OVERLAP_MINUTES', 1, 0, 30)
  ];
  if (key === 'short_subtitle') return [
    {key: 'maxChars', label: '每行最多字数', type: 'number', default: 16, min: 4, max: 80, step: 1, help: '按语义软切字幕，保留时间戳。'}
  ];
  if (TEXT_AI.has(key)) {
    const fields = [
      numeric('temperature', '生成温度', 'AI_TEMPERATURE', 0.7, 0, 2, 0.1, '控制表达的变化程度，模型是否支持以所选服务为准。'),
      numeric('topP', 'Top-P', 'AI_TOP_P', 0.8, 0, 1, 0.05),
      numeric('maxTokens', '最大输出 Token', key === 'html_article' ? 'HTML_MAX_TOKENS' : 'AI_MAX_TOKENS', modelDefaults.output, 256, 1000000)
    ];
    if (BATCH_AI.has(key)) fields.push(numeric('concurrency', '分段并发数', 'AI_SUMMARY_CONCURRENCY', modelDefaults.parallel, 1, 20));
    fields.push({key: 'prompt', label: '自定义提示词', type: 'textarea', default: '', maxLength: 20000, help: '留空沿用现有提示词模板；填写后仅替换当前节点的提示词。'});
    return fields;
  }
  if (['cover', 'image_cover'].includes(key)) {
    const fallback = key === 'image_cover' ? '1024x1536' : '1024x1024';
    const imageSize = normalizeImageSize(settingsStore.get(key === 'image_cover' ? 'IMAGE_SIZE_IMAGE_ARTICLE' : 'IMAGE_SIZE_COVER', fallback), fallback);
    const sizes = [...new Set([...IMAGE_SIZE_PRESETS, imageSize])];
    return [
      {key: 'prompt', label: key === 'image_cover' ? '图片提示词前缀' : '自定义提示词', type: 'textarea', default: '', maxLength: 20000,
        help: key === 'image_cover' ? '留空沿用默认前缀；生图文章会作为附加材料。' : '留空沿用公众号配图提示词模板。'},
      {key: 'imageSize', label: '图片尺寸', type: 'select', default: imageSize, options: sizes.map(value => ({value, label: value === 'auto' ? '由模型决定' : value})), help: '实际支持的尺寸以已配置的图片模型为准。'},
      numeric('retryCount', '最多尝试次数', 'AI_RETRY_COUNT', 3, 1, 5)
    ];
  }
  if (key === 'asr') {
    const choices = [
      {value: '16k_zh', label: '中文普通话 · 通用引擎'},
      {value: '16k_en', label: '英语 · 通用引擎'},
      {value: '16k_zh_en', label: '中英混合 · 大模型 1.0'},
      {value: '16k_zh_en_2.0', label: '中英混合 · 大模型 2.0'}
    ];
    const current = settingsStore.get('ASR_ENGINE_MODEL_TYPE', '16k_zh');
    if (!choices.some(option => option.value === current)) choices.push({value: current, label: `当前全局引擎 · ${current}`});
    return [{key: 'engineModelType', label: '识别引擎', type: 'select', default: current, options: choices, help: '不同引擎的可用性及计费以腾讯云账号配置为准。'}];
  }
  if (key === 'denoise') return [
    {key: 'denoiseEngine', label: '优先降噪引擎', type: 'select', default: settingsStore.get('AUDIO_DENOISE_ENGINE', 'rnnoise') === 'deepfilter' ? 'deepfilter' : 'rnnoise',
      options: [{value: 'rnnoise', label: 'RNNoise（失败时回退 afftdn）'}, {value: 'deepfilter', label: 'DeepFilterNet（需全局配置）'}],
      help: '引擎依赖及可执行文件路径在全局设置中配置。'},
    numeric('denoiseMix', 'RNNoise 混合强度', 'AUDIO_DENOISE_MIX', 0.85, -1, 1, 0.05),
    numeric('deepfilterSegmentSeconds', 'DeepFilterNet 分段时长（秒）', 'DEEPFILTER_SEGMENT_SECONDS', 30, 5, 300, 1, '越短进度更新越频繁，模型加载和预热开销也会增加；默认30秒，边界保留上下文。'),
    numeric('deepfilterConcurrency', 'DeepFilterNet 并发数', 'DEEPFILTER_CHUNKS', 2, 1, 4, 1, '同时处理片段数量，按CPU与内存调节；1为顺序处理，最多4。')
  ];
  return [];
}

function normalizeParameters(key, raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('节点参数格式不正确');
  const fields = new Map(parameterSchema(key).map(field => [field.key, field]));
  const normalized = {};
  for (const [name, value] of Object.entries(raw)) {
    const field = fields.get(name);
    if (!field) invalid(`此节点不支持参数「${name}」`);
    if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max
        || (field.step === 1 && !Number.isInteger(value))) invalid(`「${field.label}」必须在 ${field.min} 至 ${field.max} 范围内${field.step === 1 ? '且为整数' : ''}`);
      normalized[name] = value;
    } else if (field.type === 'select') {
      if (typeof value !== 'string' || !field.options.some(option => option.value === value)) invalid(`「${field.label}」的选项无效`);
      normalized[name] = value;
    } else {
      if (typeof value !== 'string' || value.length > field.maxLength) invalid(`「${field.label}」超过允许长度或格式无效`);
      if (value.trim() || field.allowEmpty) normalized[name] = value;
    }
  }
  return normalized;
}

function parameterOverrides(key, parameters) {
  if (key === 'section_images') return parameters.engine === 'ai'
    ? {...modelOverrides('generate_image', parameters.imageModel), IMAGE_SIZE_COVER:'1152x1536'}
    : modelOverrides('llm', parameters.textModel, 'summary');
  if (BATCH_AI.has(key)) parameters = {concurrency: modelDefaults.parallel, ...parameters};
  if (TEXT_AI.has(key) || ['llm','batch_llm','iterate_llm','refine_llm','vlm','html_layout'].includes(key)) parameters = {maxTokens: modelDefaults.output, ...parameters};
  const mappings = {
    segmentMinutes: 'SRT_SEGMENT_MINUTES', overlapMinutes: 'SRT_OVERLAP_MINUTES',
    temperature: 'AI_TEMPERATURE', topP: 'AI_TOP_P', concurrency: 'AI_SUMMARY_CONCURRENCY',
    retryCount: 'AI_RETRY_COUNT', engineModelType: 'ASR_ENGINE_MODEL_TYPE',
    denoiseEngine: 'AUDIO_DENOISE_ENGINE', denoiseMix: 'AUDIO_DENOISE_MIX', prompt: 'CANVAS_NODE_PROMPT',
    deepfilterSegmentSeconds: 'DEEPFILTER_SEGMENT_SECONDS', deepfilterConcurrency: 'DEEPFILTER_CHUNKS',
    maxTokens: ['html_layout','html_article'].includes(key) ? 'HTML_MAX_TOKENS' : 'AI_MAX_TOKENS',
    imageSize: key === 'image_cover' ? 'IMAGE_SIZE_IMAGE_ARTICLE' : 'IMAGE_SIZE_COVER'
  };
  const overrides = Object.fromEntries(Object.entries(parameters).filter(([name]) => mappings[name]).map(([name, value]) => [mappings[name], value]));
  if (['llm', 'batch_llm', 'iterate_llm', 'refine_llm', 'vlm', 'html_layout', 'generate_image'].includes(key)) Object.assign(overrides, modelOverrides(['batch_llm','iterate_llm','refine_llm','vlm','html_layout'].includes(key) ? 'llm' : key, parameters.model, parameters.modelTask || (key==='html_layout'?'htmlArticle':'summary')));
  if(['cut_units','cut_scan','cut_rank','cut_bounds','cut_edit'].includes(key)) Object.assign(overrides,modelOverrides('llm',parameters.model,parameters.modelTask||require('./cut-stages').tasks[key]));
  if(key==='cut_pick' && parameters.mode!=='local') Object.assign(overrides,modelOverrides('llm',parameters.model,parameters.modelTask||'smartCut'));
  return overrides;
}

module.exports = {parameterSchema, normalizeParameters, parameterOverrides, promptPreview};
