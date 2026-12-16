const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {settingsStore} = require('../../config/settingsStore');
const {promptPreview} = require('./parameters');
const model = require('./universal-model');

const validHtml = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><article><h1>Mock title</h1><p>Readable mock body.</p></article></body></html>';

function fixture(t, response = validHtml) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'liveflow-universal-html-'));
  t.after(() => {
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    assert.ok(path.basename(resolved).startsWith('liveflow-universal-html-'));
    fs.rmSync(resolved, {recursive: true, force: true});
  });
  const requests = [];
  t.mock.method(model, 'invokeConversation', async args => {requests.push(args);return response;});
  let serial = 0;
  const asset = (name, content) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});fs.writeFileSync(file, content);
    const format = path.extname(name).slice(1);
    return {id: `fixture-${name.replace(/\W/g, '-')}`, path: file, name, format,
      type: format === 'html' ? 'webpage' : 'document', collection: false};
  };
  const execute = (args = {}) => settingsStore.scopedRun({HTML_MAX_TOKENS: '16000', AI_MAX_TOKENS: '2048'},
    () => require('./universal-html').executeHtmlLayout({workDir: path.join(root, `output-${serial++}`),
      taskId: `html-fixture-${path.basename(root)}-${serial}`, ...args,
      parameters: {text: 'Mock article content.', ...args.parameters}}));
  return {root, requests, asset, execute};
}

const generatedHtml = result => result.outputs.find(output => output.outputPort === 'output');
const generatedContext = result => result.outputs.find(output => output.outputPort === 'context');
const lastUser = request => request.messages.findLast(message => message.role === 'user').content;

test('default HTML layout uses the HTML task, prompt, token budget and sanitized CSS reference', async t => {
  const f = fixture(t), result = await f.execute();
  assert.equal(f.requests.length, 1);
  const [request] = f.requests;
  assert.equal(request.modelTask, 'htmlArticle');
  assert.equal(request.parameters.maxTokens, 16000);
  assert.equal(request.parameters.outputFormat, 'md');
  assert.equal(request.messages[0].content, promptPreview('html_article').defaultPrompt);
  const user = lastUser(request);
  assert.match(user, /Mock article content\./);
  assert.match(user, /<style\b/i);
  assert.match(user, /font-family\s*:/i);
  assert.match(user, /background\s*:\s*linear-gradient\(/i);
  assert.match(user, /style="max-width:860px/);
  assert.doesNotMatch(user, /<\/?(?:x-dc|helmet)\b|support\.js|<script\b[^>]*text\/x-dc/i);
  const html = generatedHtml(result), context = generatedContext(result);
  assert.equal(html.type, 'webpage');assert.equal(html.format, 'html');assert.equal(html.collection, false);
  assert.equal(path.basename(html.path), 'output.html');
  assert.equal(fs.readFileSync(html.path, 'utf8'), validHtml);
  assert.equal(context.type, 'document');assert.equal(context.format, 'json');
  assert.ok(fs.statSync(context.path).isFile());
});

test('connected and selected HTML references preserve CSS and replace the implicit reference without duplicates', async t => {
  const f = fixture(t);
  const reference = f.asset('reference.html', '<html><head><style>.custom-layout{color:#123456;font-size:23px}</style></head><body><section>REFERENCE_ONE</section></body></html>');
  const other = f.asset('second.html', '<html><head><style>.second{padding:37px}</style></head><body><section>REFERENCE_TWO</section></body></html>');
  await f.execute({inputs: {attachments: [reference, other]}, attachments: [reference]});
  const user = lastUser(f.requests[0]);
  assert.match(user, /\.custom-layout\{color:#123456;font-size:23px\}/);
  assert.match(user, /\.second\{padding:37px\}/);
  assert.equal(user.split('REFERENCE_ONE').length - 1, 1);
  assert.equal(user.split('REFERENCE_TWO').length - 1, 1);
  assert.doesNotMatch(user, /【HTML 风格参考】/);
});

test('custom prompt and generation settings override HTML defaults and reference can be disabled', async t => {
  const f = fixture(t);
  await f.execute({parameters: {prompt: 'CUSTOM HTML INSTRUCTIONS', text: 'Only this body.', useReference: 'no',
    modelTask: 'article2', maxTokens: 3072, temperature: 0.2, topP: 0.45}});
  const [request] = f.requests;
  assert.equal(request.messages[0].content, 'CUSTOM HTML INSTRUCTIONS');
  assert.equal(request.modelTask, 'article2');assert.equal(request.parameters.maxTokens, 3072);
  assert.equal(request.parameters.temperature, 0.2);assert.equal(request.parameters.topP, 0.45);
  assert.equal(request.parameters.outputFormat, 'md');
  assert.match(lastUser(request), /Only this body\./);
  assert.doesNotMatch(lastUser(request), /<style\b|linear-gradient|font-family|max-width:860px/i);
});

test('HTML layout reads every material port and gives wired input and prompt their normal priority', async t => {
  const f = fixture(t);
  const legacyInput = f.asset('legacy-input.txt', 'LEGACY INPUT MUST NOT REPLACE WIRED INPUT');
  const material = f.asset('material.md', '# WIRED PRIMARY MATERIAL');
  const prompt = f.asset('prompt.txt', 'WIRED SYSTEM INSTRUCTIONS');
  const attachment = f.asset('wired-reference.txt', 'WIRED ATTACHMENT MATERIAL');
  const legacyAttachment = f.asset('selected-reference.txt', 'SELECTED ATTACHMENT MATERIAL');
  const context = f.asset('previous-context.json', JSON.stringify({version: 1, kind: 'llm-context', messages: [
    {role: 'user', content: 'EARLIER USER MATERIAL'}, {role: 'assistant', content: 'EARLIER ASSISTANT ANSWER'},
  ]}));
  const result = await f.execute({input: legacyInput, inputs: {input: material, prompt, attachments: [attachment], context},
    attachments: [legacyAttachment], parameters: {prompt: 'PARAMETER PROMPT MUST NOT WIN', text: 'INLINE BODY MATERIAL',
      contextMode: 'full', useReference: 'no'}});
  const [request] = f.requests;
  assert.equal(request.messages[0].content, 'WIRED SYSTEM INSTRUCTIONS');
  assert.deepEqual(request.messages.map(message => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(request.messages[1].content, 'EARLIER USER MATERIAL');
  assert.equal(request.messages[2].content, 'EARLIER ASSISTANT ANSWER');
  const user = lastUser(request);
  for (const text of ['WIRED PRIMARY MATERIAL', 'WIRED ATTACHMENT MATERIAL', 'SELECTED ATTACHMENT MATERIAL', 'INLINE BODY MATERIAL']) {
    assert.ok(user.includes(text), `the request must contain ${text}`);
  }
  assert.doesNotMatch(user, /LEGACY INPUT MUST NOT REPLACE/);
  const savedContext = JSON.parse(fs.readFileSync(generatedContext(result).path, 'utf8'));
  assert.equal(savedContext.version, 1);assert.equal(savedContext.kind, 'llm-context');
  assert.deepEqual(savedContext.messages.slice(0, 2), request.messages.slice(1, 3));
  assert.equal(savedContext.messages.at(-1).content, validHtml);
  assert.equal(savedContext.messages.at(-2).content, user);
});

test('legacy single input remains readable when no wired primary port is supplied', async t => {
  const f = fixture(t), input = f.asset('legacy.txt', 'LEGACY BODY STILL WORKS');
  await f.execute({input, parameters: {useReference: 'no'}});
  assert.match(lastUser(f.requests[0]), /LEGACY BODY STILL WORKS/);
});

test('model HTML is cleaned of fences and platform artifacts while preserving visible content and CSS', async t => {
  const response = [
    'Here is the generated layout:', '```html', '<!DOCTYPE html><html><head>',
    '<style>.article { color: #c8161c; padding: 24px; }</style>',
    '<script src="./support.js"></script></head><body><x-dc><helmet>',
    '<style>.hero { background: linear-gradient(red, white); }</style></helmet>',
    '<article class="article"><h1>Clean title</h1><p>Actual visible article body.</p></article>',
    '<script type="text/x-dc">PLATFORM_PAYLOAD</script></x-dc></body></html>',
    '```', '<script src="./support.js">TRAILING_PLATFORM_PAYLOAD</script>',
  ].join('\n');
  const f = fixture(t, response), result = await f.execute({parameters: {useReference: 'no'}});
  const html = fs.readFileSync(generatedHtml(result).path, 'utf8');
  assert.match(html, /^<!DOCTYPE html>/i);
  assert.match(html, /Actual visible article body\./);
  assert.match(html, /\.article\s*\{\s*color:\s*#c8161c/);
  assert.match(html, /\.hero\s*\{\s*background:\s*linear-gradient/);
  assert.doesNotMatch(html, /```|Here is the generated layout|<\/?(?:x-dc|helmet)\b|support\.js|PLATFORM_PAYLOAD/i);
  const context = JSON.parse(fs.readFileSync(generatedContext(result).path, 'utf8'));
  assert.equal(context.messages.at(-1).content, response, 'cleaning the HTML artifact must preserve the original model conversation');
});

test('recognizable HTML body fragments can be used as layout results', async t => {
  const fragment = '<article><h1>Article fragment</h1><p>Nonempty body content.</p></article>';
  const f = fixture(t, fragment), result = await f.execute({parameters: {useReference: 'no'}});
  assert.equal(fs.readFileSync(generatedHtml(result).path, 'utf8'), fragment);
  assert.ok(generatedContext(result));
});

test('empty, Markdown and structure without visible article content are rejected', async t => {
  for (const [label, response] of [
    ['empty', ''], ['whitespace', '   \n\t'], ['Markdown', '# A Markdown heading\n\nThis is Markdown.'],
    ['style-only', '<style>body { color: red; }</style>'],
    ['script-only', '<script>console.log("not article content")</script>'],
    ['empty-body', '<html><head><title>Metadata only</title></head><body></body></html>'],
    ['empty-main', '<main><!-- no content --></main>'],
  ]) await t.test(label, async subtest => {
    const f = fixture(subtest, response);
    await assert.rejects(f.execute({parameters: {useReference: 'no'}}));
    assert.equal(f.requests.length, 1);
    const outputDirectories = fs.readdirSync(f.root).filter(name => name.startsWith('output-'));
    assert.ok(outputDirectories.every(name => !fs.existsSync(path.join(f.root, name, 'output.html'))),
      'rejected model output cannot leave a successful HTML artifact');
  });
});

test('generated self-contained HTML renders to a real PNG with an available local Chrome', async t => {
  const configured = require('../../config').tools.chromePath;
  const knownChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browserPath = configured && fs.existsSync(configured) ? configured : fs.existsSync(knownChrome) ? knownChrome : null;
  if (!browserPath) return t.skip('No configured or known local Chrome is available');
  const logger = require('../../utils/logger');
  for (const key of ['step', 'info', 'success', 'debug', 'warn', 'error']) t.mock.method(logger, key, () => {});
  const selfContained = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
    + 'html,body{margin:0;padding:0;background:#fff}article{box-sizing:border-box;width:860px;padding:36px;'
    + 'font:20px sans-serif;color:#222}h1{font-size:32px;color:#a51419}</style></head>'
    + '<body><article><h1>Local layout render</h1><p>A small self-contained article verifies the HTML to PNG path.</p></article></body></html>';
  const f = fixture(t, selfContained), result = await f.execute({parameters: {useReference: 'no'}});
  const before = settingsStore.getAll();
  const image = await settingsStore.scopedRun({CHROME_PATH: browserPath}, () => require('./adapters').executeScript({
    key: 'long_image', input: generatedHtml(result), workDir: path.join(f.root, 'png'), parameters: {},
    taskId: `html-render-${path.basename(f.root)}`,
  }));
  assert.deepEqual(settingsStore.getAll(), before, 'using an installed browser cannot persist a settings change');
  const artifact = image.outputs ? image.outputs.find(output => output.outputPort === 'output') : image;
  assert.equal(artifact.type, 'image');assert.equal(artifact.format, 'png');
  const bytes = fs.readFileSync(artifact.path);
  assert.ok(bytes.length > 24);
  assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  assert.ok(bytes.readUInt32BE(16) > 0);assert.ok(bytes.readUInt32BE(20) > 0);
});
