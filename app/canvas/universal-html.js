const path = require('path');
const config = require('../../config');
const {throwIfCancelled} = require('../../utils/cancellation');
const {readDocument, writeDocument} = require('./universal-documents');
const {cleanHtmlOutput, sanitizeReference} = require('../../script/16_gen_html_article');

const REFERENCE_HTML_PATH = path.join(__dirname, '..', '..', 'agent', 'HTML参考网页.html');
const BODY_ELEMENTS = new Set(['main', 'article', 'section', 'div', 'p', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'figure', 'figcaption', 'blockquote', 'pre', 'dl', 'dt', 'dd', 'img', 'svg']);
const HIDDEN_ELEMENTS = new Set(['head', 'script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed']);

/** Parsing alone repairs plain Markdown into a body, so require real markup. */
async function assertBodyHtml(html) {
  const {parse} = await import('parse5');
  const document = parse(html, {sourceCodeLocationInfo: true});
  let body;
  const findBody = node => {
    if (node.tagName === 'body') body = node;
    for (const child of node.childNodes || []) findBody(child);
  };
  findBody(document);
  let structured = false, content = false;
  const visit = (node, insideStructure = false) => {
    if (HIDDEN_ELEMENTS.has(node.tagName)) return;
    const structure = BODY_ELEMENTS.has(node.tagName) || node.tagName === 'body' && node.sourceCodeLocation;
    if (structure) structured = true;
    const inside = insideStructure || Boolean(structure);
    if (inside && node.nodeName === '#text' && /[^\s\u200b-\u200d\ufeff]/u.test(node.value || '')) content = true;
    if (node.tagName === 'img' && node.attrs?.some(attribute => attribute.name === 'src' && attribute.value.trim())) content = true;
    if (node.tagName === 'svg' && node.childNodes?.some(child => ['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line', 'text'].includes(child.tagName))) content = true;
    for (const child of node.childNodes || []) visit(child, inside);
  };
  if (body) visit(body);
  if (!structured || !content) throw new Error('模型未返回有效 HTML 正文，请要求输出包含正文结构的 HTML，不能使用空内容或普通 Markdown');
}

async function referenceText(enabled) {
  if (!enabled) return '';
  try {
    const source = (await readDocument(REFERENCE_HTML_PATH, 2 * 1024 * 1024)).toString('utf8').replace(/^\uFEFF/, '');
    const reference = sanitizeReference(source);
    return reference ? ['【HTML 风格参考】沿用以下原始网页的结构、配色、字体、卡片与表格样式，正文内容来自任务材料：',
      '```html', reference, '```'].join('\n') : '';
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

async function executeHtmlLayout({input, inputs = {}, attachments = [], workDir, taskId, parameters = {}} = {}) {
  throwIfCancelled(taskId);
  const useReference = parameters.useReference ?? 'yes';
  if (!['yes', 'no'].includes(useReference)) throw new Error('HTML 风格参考开关参数无效');
  const connectedAttachments = Array.isArray(inputs.attachments) ? inputs.attachments : inputs.attachments ? [inputs.attachments] : [];
  const isHtmlReference = asset => ['html', 'htm'].includes(String(asset?.format || path.extname(asset?.path || '').slice(1)).toLowerCase());
  const hasHtmlReference = [...connectedAttachments, ...attachments].some(isHtmlReference);
  // An explicitly connected HTML reference replaces the implicit built-in one.
  const reference = await referenceText(useReference === 'yes' && !hasHtmlReference);
  const prepared = new Map();
  const prepare = async asset => {
    if (!isHtmlReference(asset)) return asset;
    const key = asset.id || asset.path;
    if (prepared.has(key)) return prepared.get(key);
    // Generic document parsing strips CSS. Keep sanitized markup as text so the
    // layout model actually receives the reference's visual rules.
    const source = (await readDocument(asset.path, 2 * 1024 * 1024)).toString('utf8').replace(/^\uFEFF/, '');
    const content = sanitizeReference(source);
    if (!content) throw new Error('HTML 参考附件为空，请选择包含样式与正文结构的参考网页');
    const document = await writeDocument(path.join(workDir, 'references'), `reference-${prepared.size}`, content, 'txt', taskId);
    const converted = {...asset, ...document, id: asset.id, name: asset.name, type: 'document', format: 'txt'};
    prepared.set(key, converted);
    return converted;
  };
  const preparedInputs = {...inputs, attachments: []}, preparedAttachments = [];
  for (const asset of connectedAttachments) preparedInputs.attachments.push(await prepare(asset));
  for (const asset of attachments) preparedAttachments.push(await prepare(asset));
  const prompt = parameters.prompt?.trim() || require('./parameters').promptPreview('html_article')?.defaultPrompt;
  if (!inputs.prompt && !prompt) throw new Error('HTML 排版提示词为空，请填写系统指令或连接提示词文档');
  const configuredMaximum = Number(config.ai.htmlMaxTokens);
  const result = await require('./universal-ai').executeUniversalLlm({input, inputs: preparedInputs, attachments: preparedAttachments,
    workDir: path.join(workDir, 'layout-draft'), taskId, parameters: {...parameters,
      outputFormat: 'md', modelTask: parameters.modelTask || 'htmlArticle',
      maxTokens: parameters.maxTokens ?? (Number.isFinite(configuredMaximum) && configuredMaximum > 0 ? configuredMaximum : 16000),
      prompt, text: [parameters.text?.trim(), reference].filter(Boolean).join('\n\n')}});
  throwIfCancelled(taskId);
  const document = result?.outputs?.find(output => (output.outputPort || 'output') === 'output');
  const context = result?.outputs?.find(output => output.outputPort === 'context');
  if (!document?.path || !context?.path) throw new Error('HTML 排版未产出完整的文档和会话上下文');
  const html = cleanHtmlOutput((await readDocument(document.path)).toString('utf8'));
  await assertBodyHtml(html);
  throwIfCancelled(taskId);
  const output = await writeDocument(workDir, 'output', html, 'html', taskId);
  return {outputs: [{...output, type: 'webpage'}, context]};
}

module.exports = {executeHtmlLayout};
