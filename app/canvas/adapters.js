const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const catalog = require('../../shared/canvas-catalog.json');
const {settingsStore} = require('../../config/settingsStore');
const {normalizeParameters, parameterOverrides} = require('./parameters');

const scripts = new Map(catalog.scripts.map((script) => [script.key, script]));

function assertInput(definition, input) {
  const port = definition.inputs[0];
  if (!port || !input && port.optional) return;
  if (!input || typeof input.path !== 'string') throw new Error('缺少可读取的输入素材');
  if (!port.types.includes(input.type)
    || (port.formats && !port.formats.includes(String(input.format || '').toLowerCase()))
    || (port.collectionFormats ? port.collectionFormats.includes(input.format) : Boolean(port.collection)) !== Boolean(input.collection)) {
    throw new Error(`${definition.label} 的输入类型不匹配，需要${port.label}`);
  }
  const stats = fs.statSync(input.path);
  if (input.collection ? !stats.isDirectory() : !stats.isFile()) {
    throw new Error(`${port.label} 必须是${input.collection ? '文档集合' : '文件'}`);
  }
}

// Existing split/merge scripts use different metadata keys. Normalize a copy,
// allowing typed subtitle collections to be consumed without mutating inputs.
function prepareSubtitleCollection(inputDir, workDir) {
  const metadata = JSON.parse(fs.readFileSync(path.join(inputDir, 'metadata.json'), 'utf8'));
  const segments = metadata.segments || metadata.pairs;
  if (!Array.isArray(segments) || !segments.length) throw new Error('字幕集合缺少有效的分段元数据');
  const staging = path.join(workDir, 'input-collection');
  fs.mkdirSync(staging, { recursive: true });
  const root = fs.realpathSync(inputDir);
  const normalized = segments.map((segment, index) => {
    for (const field of ['srt', 'txt']) {
      const fileName = segment[field];
      if (typeof fileName !== 'string' || path.basename(fileName) !== fileName) {
        throw new Error('字幕集合包含非法文件引用');
      }
      const source = fs.realpathSync(path.join(inputDir, fileName));
      const relative = path.relative(root, source);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('字幕集合文件不在素材目录内');
      fs.copyFileSync(source, path.join(staging, fileName));
    }
    return { ...segment, index: index + 1 };
  });
  fs.writeFileSync(path.join(staging, 'metadata.json'), JSON.stringify({ ...metadata, segments: normalized }), 'utf8');
  return staging;
}

function isolatedHtml(inputPath, workDir) {
  // Imported HTML must not execute code or read remote/local subresources in
  // the screenshot browser. Inline styles/data images cover generated pages.
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">`;
  // CSP does not prevent meta refresh navigation. Drop imported meta/base
  // elements as well, then put our policy first in the document head.
  const source = fs.readFileSync(inputPath, 'utf8')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');
  const html = /<head\b[^>]*>/i.test(source)
    ? source.replace(/<head\b[^>]*>/i, (head) => head + policy)
    : `<!doctype html><head>${policy}</head><body>${source}</body>`;
  const safePath = path.join(workDir, 'render-input.html');
  fs.writeFileSync(safePath, html, 'utf8');
  return safePath;
}

/**
 * Execute one allow-listed existing script and return a single typed artifact.
 * The caller supplies a unique workDir for each run/node and initializes the
 * shared settings store. No user-provided shell command or script path is run.
 */
async function executeScript({ key, input, inputs = {}, attachments = [], workDir, taskId = null, parameters = {} }) {
  const normalized = normalizeParameters(key, parameters);
  return settingsStore.scopedRun(parameterOverrides(key, normalized), () => executeConfiguredScript({key, input, inputs, attachments, workDir, taskId, parameters: normalized}));
}

async function executeConfiguredScript({ key, input, inputs, attachments, workDir, taskId, parameters }) {
  const definition = scripts.get(key);
  if (!definition) throw new Error(`未知的工作流节点: ${key}`);
  inputs = {...inputs, ...(input && !inputs.input ? {input} : {})};
  input = inputs.input;
  for (const [index, port] of definition.inputs.entries()) {
    const value = inputs[port.id || (index === 0 ? 'input' : `input-${index}`)];
    const values = port.multiple ? (Array.isArray(value) ? value : value ? [value] : []) : [value];
    if (!values.length && !port.optional) throw new Error(`缺少${port.label}`);
    for (const asset of values) assertInput({...definition,inputs:[port]},asset);
  }
  assertInput(definition, input);
  const outputRoot = path.resolve(workDir);
  fs.mkdirSync(outputRoot, { recursive: true });
  if(key.startsWith('cut_'))return require('./smart-cut').execute({key,input,prompt:inputs.prompt,transcript:inputs.cutTranscript,source:inputs.cutSource,parameters,workDir:outputRoot,taskId});
  const universal = {
    text_input: ['./universal-documents','executeTextInput'], parse_document: ['./universal-documents','executeParseDocument'],
    group_documents: ['./universal-documents','executeGroupDocuments'], collection_item: ['./universal-documents','executeCollectionItem'],
    iterate_llm: ['./universal-iteration','executeIterateLlm'], refine_llm: ['./universal-ai','executeRefineLlm'],
    llm: ['./universal-ai','executeUniversalLlm'], vlm: ['./universal-ai','executeUniversalLlm'],
    asr: ['./universal-asr','executeAsr'], transcode: ['./universal-audio','executeTranscode']
    , html_layout: ['./universal-html','executeHtmlLayout']
  }[key];
  if (universal) {
    const raw = await require(universal[0])[universal[1]]({input:inputs.input,inputs,attachments,workDir:outputRoot,taskId,parameters,multimodal:key==='vlm'});
    const rawOutputs = Array.isArray(raw.outputs) ? raw.outputs : [raw];
    const outputs = rawOutputs.map(artifact => {
      const port = definition.outputs.find((item,index)=>(item.id || (index===0?'output':`output-${index}`)) === (artifact.outputPort || 'output'));
      if (!port) throw new Error('节点输出了未声明的端口');
      const declaredFormat = port.formatParameter ? parameters[port.formatParameter] || port.format : port.format;
      if (artifact.type !== port.type || artifact.format !== declaredFormat || Boolean(artifact.collection) !== Boolean(port.collection)) throw new Error('节点实际输出与声明的端口类型不一致');
      const checked = validateOutput(definition,outputRoot,artifact.path,{...port,format:artifact.format});
      return {...checked,...artifact};
    });
    return Array.isArray(raw.outputs) ? {...outputs[0],outputs} : outputs[0];
  }
  const output = definition.outputs[0];
  let outputPath = path.join(outputRoot, output.collection ? 'output' : `output.${output.format}`);
  if (output.collection) fs.mkdirSync(outputPath, { recursive: true });

  // Legacy subtitle helpers split blocks on LF blank lines. Normalize an
  // isolated UTF-8 copy so Windows CRLF / BOM imports keep all subtitle cues,
  // while preserving the originally uploaded bytes for download and reuse.
  if (input?.type === 'document' && String(input.format).toLowerCase() === 'srt' && !input.collection && !['llm', 'generate_image'].includes(key)) {
    const normalizedPath = path.join(outputRoot, 'input-normalized.srt');
    const content = fs.readFileSync(input.path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    fs.writeFileSync(normalizedPath, content, 'utf8');
    input = { ...input, path: normalizedPath };
  }

  switch (key) {
    case 'llm':
      outputPath = await require('./ai-nodes').executeLlm({input, attachments, parameters, outputPath, taskId});
      break;
    case 'split_document':
      outputPath = await require('./document-batch').splitDocument({input, parameters, outputPath, taskId});
      break;
    case 'batch_llm':
      outputPath = await require('./document-batch').batchLlm({input, attachments, parameters, outputPath, taskId});
      break;
    case 'merge_documents':
      outputPath = await require('./document-batch').mergeDocuments({input, outputPath, taskId, parameters});
      break;
    case 'generate_image': {
      const result = await require('./ai-nodes').executeImage({input, parameters, outputPath, taskId});
      outputPath = result.path;
      // The model may return JPEG/WebP even when its response labels it PNG.
      // Keep the artifact's actual bytes, extension and registered format aligned.
      return validateOutput(definition, outputRoot, outputPath, {...output, format: result.format});
    }
    case 'transcode':
      outputPath = await require('../../script/01_transcode').transcode(input.path, outputRoot, taskId);
      break;
    case 'denoise': {
      const ffmpegPath = require('../../config').tools.ffmpegPath;
      if (ffmpegPath) require('fluent-ffmpeg').setFfmpegPath(ffmpegPath);
      const result = await require('../../script/01_transcode').denoiseAudioFile(input.path, outputPath, taskId);
      if (!result.ok) throw new Error('所有降噪引擎均失败，未生成降噪音频');
      break;
    }
    case 'asr': {
      const prefix = `canvas-${randomUUID()}`;
      const {normalizeCosPrefix, DEFAULT_COS_PREFIX} = require('../../utils/cosPath');
      const root = normalizeCosPrefix(settingsStore.get('COS_OUTPUT_PREFIX', DEFAULT_COS_PREFIX));
      const url = await require('../../script/02_upload_cos').uploadAudio(input.path, prefix, taskId, `${root}/_asr`, input.name);
      await require('../../script/03_asr').performAsr(url, outputPath, taskId);
      break;
    }
    case 'split_srt': {
      const { segmentMinutes } = require('../../config').srtSplit;
      if (!Number.isFinite(segmentMinutes) || segmentMinutes <= 0) {
        throw new Error('字幕拆分时长必须为大于 0 的分钟数，请检查 SRT_SEGMENT_MINUTES 设置');
      }
      require('../../script/04_split_srt').splitSrt(input.path, outputPath, taskId);
      break;
    }
    case 'merge_srt':
      require('../../script/05_merge_srt').mergeSrt(prepareSubtitleCollection(input.path, outputRoot), outputPath, taskId);
      break;
    case 'full_transcript':
      require('../../script/05_merge_srt').mergeAllSrt(prepareSubtitleCollection(input.path, outputRoot), outputPath, taskId);
      break;
    case 'summary_parts':
      await require('../../script/06_gen_summary').generateSummary(input.path, outputPath, taskId);
      break;
    case 'summary_merge':
      require('../../script/07_merge_summary').mergeSummary(input.path, outputPath, taskId);
      break;
    case 'article':
      await require('../../script/08_gen_article').generateArticle(input.path, outputPath, taskId);
      break;
    case 'article2':
      await require('../../script/08_gen_article').generateArticle2(input.path, outputPath, taskId);
      break;
    case 'image_article':
      await require('../../script/09_gen_image_article').generateImageArticle(input.path, outputPath, taskId);
      break;
    case 'cover':
      await require('../../script/10_gen_cover').generateCoverFromArticle(input.path, outputPath, taskId);
      break;
    case 'image_cover':
      await require('../../script/10_gen_cover').generateCoverFromImageArticle(input.path, outputPath, taskId);
      break;
    case 'timeline': {
      const script = require('../../script/11_gen_timeline');
      const partsDir = path.join(outputRoot, 'parts');
      await script.generateTimelineParts(input.path, partsDir, taskId);
      script.mergeTimeline(partsDir, outputPath, taskId);
      break;
    }
    case 'clips': {
      const script = require('../../script/12_gen_clips');
      const partsDir = path.join(outputRoot, 'parts');
      await script.generateClipsParts(input.path, partsDir, taskId);
      script.mergeClips(partsDir, outputPath, taskId);
      break;
    }
    case 'render_html':
      require('../../script/13_render_html').renderArticleHtml(input.path, outputPath, taskId);
      break;
    case 'short_subtitle':
      require('../../script/15_gen_short_subtitle').generateShortSubtitle(input.path, outputPath, taskId, {maxChars: parameters.maxChars});
      break;
    case 'html_article':
      await require('../../script/16_gen_html_article').generateHtmlArticle(input.path, outputPath, taskId);
      break;
    case 'section_images': {
      const itemCount = await require('./section-images').generate({input, inputs, outputPath, parameters, taskId});
      return {...validateOutput(definition, outputRoot, outputPath, output), itemCount};
    }
    case 'long_image':
      await require('../../script/17_render_long_image').renderHtmlToImage(isolatedHtml(input.path, outputRoot), outputPath, taskId);
      break;
    default:
      throw new Error(`尚未实现的工作流节点: ${key}`);
  }

  return validateOutput(definition, outputRoot, outputPath, output);
}

function validateOutput(definition, outputRoot, outputPath, output) {
  if (typeof outputPath !== 'string') throw new Error(`${definition.label} 没有返回输出文件`);
  const realOutput = fs.realpathSync(outputPath);
  const relative = path.relative(fs.realpathSync(outputRoot), realOutput);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('节点输出不在本次运行目录内');
  const stats = fs.statSync(realOutput);
  if (output.collection) {
    if (!stats.isDirectory() || !fs.readdirSync(realOutput).some((file) => file.endsWith(`.${output.format}`))) {
      throw new Error(`${definition.label} 未产生有效的文档集合`);
    }
  } else if (!stats.isFile() || stats.size === 0) {
    throw new Error(`${definition.label} 未产生有效的输出文件`);
  }
  const itemCount = output.collection && ['split_document', 'batch_llm'].includes(definition.key)
    ? JSON.parse(fs.readFileSync(path.join(realOutput, 'manifest.json'), 'utf8')).items.length : null;
  return { path: outputPath, type: output.type, format: output.format, collection: Boolean(output.collection), name: path.basename(outputPath),
    ...(Number.isSafeInteger(itemCount) && itemCount > 0 && itemCount <= 100 ? {itemCount} : {}) };
}

module.exports = { executeScript };
