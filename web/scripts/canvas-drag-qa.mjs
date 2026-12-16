// Runs the real canvas UI with an in-memory API. No user project or API server
// is opened. Use PLAYWRIGHT_MODULE for an existing external Playwright install.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer} from 'vite';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../..', import.meta.url));
let playwright;
try {playwright = require('playwright');}
catch {
  if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Install Playwright or set PLAYWRIGHT_MODULE to its existing package directory.');
  const modulePath = process.env.PLAYWRIGHT_MODULE;
  playwright = await import(pathToFileURL(fs.statSync(modulePath).isDirectory() ? path.join(modulePath, 'index.mjs') : modulePath).href);
}
const {settingsStore} = require('../../config/settingsStore');
const {parameterSchema, promptPreview} = require('../../app/canvas/parameters');
const catalog = settingsStore.scopedRun({SETTINGS_SCHEMA_VERSION: 2, MODEL_SOURCES_JSON: '[]', TASK_MODEL_BINDINGS_JSON: '{}'}, () => ({
  ...require('../../shared/canvas-catalog.json'),
  scripts: require('../../shared/canvas-catalog.json').scripts.map(script => ({...script, parameters: parameterSchema(script.key), promptPreview: promptPreview(script.key)}))
}));
const initialGraph = {nodes: [
  {id: 'text', kind: 'script', position: {x: 80, y: 100}, data: {scriptKey: 'text_input', label: '拖动验收 · 文字', parameters: {text: '这段提示词可以选中文字和复制。\n展开、编辑与拖动应当各自正常工作。'}}},
  {id: 'llm', kind: 'script', position: {x: 500, y: 100}, data: {scriptKey: 'llm', label: '拖动验收 · LLM', parameters: {prompt: '提示词正文可以选择。请保留交互能力。'}}},
  {id: 'iterate', kind: 'script', position: {x: 920, y: 100}, data: {scriptKey: 'iterate_llm', label: '拖动验收 · 遍历', parameters: {prompt: '逐段处理。'}}}
], edges: []};
let project, saves = [], unexpected = [];
const resetProject = () => {project = {id: 'isolated-drag-qa', name: '隔离拖动验收', revision: 1, graph: structuredClone(initialGraph), assets: [], run: null, runtime: {iterate: {status: 'completed', outputs: [], progress: {mode: 'stages', total: 5, completed: 5, items: Array.from({length: 5}, (_, index) => ({index: index + 1, label: `第 ${index + 1} 段`, status: 'completed'}))}}}};};
resetProject();
let vite;
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (!pathname.startsWith('/api/')) return vite.middlewares(request, response);
  const json = (value, status = 200) => {response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});response.end(JSON.stringify(value));};
  if (request.method === 'GET' && pathname === '/api/canvas/catalog') return json(catalog);
  if (request.method === 'GET' && pathname === '/api/canvas/projects') return json([{id: project.id, name: project.name, revision: project.revision}]);
  if (pathname === `/api/canvas/projects/${project.id}`) {
    if (request.method === 'GET') return json(project);
    if (request.method === 'PUT') {
      let body = '';
      request.on('data', chunk => {body += chunk;});
      request.on('end', () => {
        const update = JSON.parse(body);
        assert.equal(update.revision, project.revision);
        project = {...project, ...update, revision: project.revision + 1};
        saves.push(structuredClone(project.graph));
        json(project);
      });
      return;
    }
  }
  unexpected.push({pathname, method: request.method});
  json({error: 'Blocked by isolated canvas QA'}, 404);
});
vite = await createServer({configFile: false, root: path.join(root, 'web'), base: '/canvas/', server: {middlewareMode: true, hmr: {server}}, logLevel: 'error'});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await playwright.chromium.launch({headless: !process.argv.includes('--headed'),
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome'})});
const page = await browser.newPage({viewport: {width: 1920, height: 1200}});
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
const node = id => page.locator(`.product-workspace [data-id="${id}"]`);
const positions = () => page.locator('.product-workspace .react-flow__node').evaluateAll(elements => Object.fromEntries(elements.map(element => {
  const transform = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return [element.dataset.id, {x: transform.m41, y: transform.m42}];
})));
const viewport = () => page.locator('.product-workspace .react-flow__viewport').evaluate(element => {
  const transform = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return {x: transform.m41, y: transform.m42, zoom: transform.m11};
});
const dragAt = async (x, y, dx, dy, button = 'left') => {
  await page.mouse.move(x, y);
  await page.mouse.down({button});
  await page.mouse.move(x + Math.sign(dx || 1) * 4, y + Math.sign(dy || 1) * 4);
  await page.mouse.move(x + dx, y + dy, {steps: 6});
  await page.mouse.up({button});
  await page.waitForTimeout(80);
};
const drag = async (target, dx = 60, dy = 30) => {
  const box = await target.boundingBox();
  assert.ok(box, 'drag target is visible');
  await dragAt(box.x + Math.min(25, box.width / 2), box.y + Math.min(16, box.height / 2), dx, dy);
};
const reset = async () => {
  await page.waitForTimeout(750);
  resetProject();
  await page.goto(`${origin}/canvas/?project=${project.id}`);
  await node('text').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
};
const moved = (before, after, id, label) => assert.ok(Math.hypot(after[id].x - before[id].x, after[id].y - before[id].y) > 15, label);
const marquee = async () => {
  const boxes = await Promise.all(['text', 'llm'].map(id => node(id).boundingBox()));
  const x1 = Math.min(...boxes.map(box => box.x)) - 18;
  const y1 = Math.min(...boxes.map(box => box.y)) - 18;
  const x2 = Math.max(...boxes.map(box => box.x + box.width)) + 18;
  const y2 = Math.max(...boxes.map(box => box.y + box.height)) + 18;
  await dragAt(x1, y1, x2 - x1, y2 - y1);
  await page.waitForFunction(() => document.querySelectorAll('.product-workspace .react-flow__node.selected').length === 2);
};
const checks = [];
try {
  await reset();
  let before = await positions();
  await drag(node('text').locator('article > header'));
  let after = await positions();
  moved(before, after, 'text', 'an unselected node header must move');
  before = after;
  await drag(node('text').locator('article > header'));
  after = await positions();
  moved(before, after, 'text', 'an already selected node header must move');
  before = after;
  await drag(node('text').locator('.script-tags'));
  after = await positions();
  moved(before, after, 'text', 'noninteractive card body must move');
  before = after;
  await drag(node('text').locator('.node-prompt-preview > header'));
  after = await positions();
  moved(before, after, 'text', 'the prompt preview heading must move the node');
  await page.waitForTimeout(800);
  const saved = project.graph.nodes.find(item => item.id === 'text').position;
  assert.ok(Math.hypot(saved.x - after.text.x, saved.y - after.text.y) < 1, 'the final drag position must survive saving');
  checks.push('unselected/selected header, body and prompt-heading drag; persisted final position');

  before = await positions();
  await node('text').locator('.node-prompt-preview summary').first().click();
  const pre = node('text').locator('.node-prompt-preview pre').first();
  await pre.waitFor({state: 'visible'});
  const box = await pre.boundingBox();
  await dragAt(box.x + 12, box.y + 14, Math.min(160, box.width - 28), 0);
  assert.ok((await page.evaluate(() => window.getSelection().toString())).trim().length > 0, 'prompt text must be selectable with the mouse');
  assert.deepEqual(await positions(), before, 'selecting prompt text must not move a node');
  checks.push('prompt expansion and native mouse text selection');

  await reset();
  await marquee();
  before = await positions();
  await drag(node('text').locator('article > header'));
  after = await positions();
  moved(before, after, 'text', 'selected source node must move');
  moved(before, after, 'llm', 'the other selected node must move with its group');
  assert.ok(Math.abs((after.text.x - before.text.x) - (after.llm.x - before.llm.x)) < 1, 'selected nodes keep their relative positions');
  checks.push('blank left-button marquee and group drag from a selected header');

  await reset();
  await marquee();
  const edit = node('llm').locator('.node-edit-prompt');
  const editBox = await edit.boundingBox();
  assert.equal(await page.evaluate(({x, y}) => document.elementFromPoint(x, y).closest('button')?.classList.contains('node-edit-prompt') || false,
    {x: editBox.x + editBox.width / 2, y: editBox.y + editBox.height / 2}), true, 'a selection outline must not cover card controls');
  before = await positions();
  await edit.click();
  await page.locator('.product-inspector textarea[data-field-key="prompt"]').waitFor();
  assert.equal(await page.locator('.product-inspector textarea[data-field-key="prompt"]').evaluate(element => element === document.activeElement), true);
  await page.locator('.product-inspector .inspector-tabs button').filter({hasText: /^节点$/}).click();
  assert.equal(await page.locator('.product-inspector .script-description').isVisible(), true);
  assert.deepEqual(await positions(), before, 'card and inspector controls must not move a node');
  checks.push('card editing and inspector tabs remain clickable after marquee selection');

  await reset();
  before = await positions();
  let beforeViewport = await viewport();
  const pane = await page.locator('.product-workspace .react-flow').boundingBox();
  await dragAt(pane.x + 25, pane.y + pane.height - 200, 70, 35, 'middle');
  let afterViewport = await viewport();
  assert.ok(Math.hypot(afterViewport.x - beforeViewport.x, afterViewport.y - beforeViewport.y) > 20, 'middle-button drag must pan the canvas');
  assert.deepEqual(await positions(), before, 'panning must not change graph positions');
  beforeViewport = afterViewport;
  const promptBox = await node('text').locator('.node-prompt-preview > header').boundingBox();
  await page.keyboard.down('Space');
  await page.waitForTimeout(50);
  await dragAt(promptBox.x + 20, promptBox.y + 9, 60, 30);
  await page.keyboard.up('Space');
  await page.waitForTimeout(80);
  afterViewport = await viewport();
  assert.ok(Math.hypot(afterViewport.x - beforeViewport.x, afterViewport.y - beforeViewport.y) > 20, 'Space drag over a card must pan the canvas');
  assert.deepEqual(await positions(), before, 'Space panning must not change graph positions');
  await drag(node('text').locator('article > header'));
  moved(before, await positions(), 'text', 'normal node dragging must recover after releasing Space');
  checks.push('middle-button pan, Space pan over a card, and drag recovery after releasing Space');

  await reset();
  await drag(node('iterate').locator('article > header'), -50, 30);
  await node('iterate').locator('.processing-items summary').click();
  assert.equal(await node('iterate').locator('.processing-items li').count(), 5);
  checks.push('iteration container drag and expandable item progress');
  assert.deepEqual(unexpected, [], 'no real or unexpected API actions are allowed');
  assert.deepEqual(errors, [], 'the UI must not produce browser errors');
  const output = path.join(root, 'output', 'playwright');
  fs.mkdirSync(output, {recursive: true});
  await page.getByTitle('收起编辑面板', {exact: true}).click();
  await page.getByTitle('适应画布', {exact: true}).click();
  await page.waitForTimeout(400);
  await page.screenshot({path: path.join(output, 'canvas-drag-qa.png'), fullPage: true});
  console.log(JSON.stringify({passed: checks.length, checks, mockSaves: saves.length, realProjectWrites: 0}, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  await vite.close();
}
