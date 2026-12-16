const test = require('node:test');
const assert = require('node:assert/strict');

const model = import('../../web/src/canvas/file-preview-model.mjs');
const types = import('../../web/src/canvas/preview-file-types.mjs');

test('HTML preview keeps full-page inline styling and Chinese content while replacing active policy and network entry points', async () => {
  const {previewHtml, HTML_PREVIEW_POLICY} = await model;
  const source = `<!doctype html><html lang="zh-CN"><head><meta http-equiv="refresh" content="0;url=https://example.invalid"><meta http-equiv="Content-Security-Policy" content="default-src *"><link rel="stylesheet" href="https://example.invalid/style.css"><style>.page{width:1080px;background:#9B0303}</style></head><body onload="parent.postMessage('bad','*')"><h1>财经日报</h1><a href="&#106;avascript:alert(1)">危险链接</a><a href="https://example.invalid">外链</a><a href="#section">目录</a><img src="https://example.invalid/pixel" srcset="https://example.invalid/pixel 2x" onerror="alert(1)"><script>parent.__previewAttack=1</script><iframe srcdoc="bad"></iframe><form action="https://example.invalid"><input></form><object data="https://example.invalid"></object><base href="https://example.invalid"><svg><a href="#x"><set attributeName="href" to="https://example.invalid"></set></a></svg><template><script>alert(2)</script><img src="https://example.invalid/hidden"></template></body></html>`;
  const result = previewHtml(source);
  assert.ok(result.startsWith('<!doctype html><html lang="zh-CN">'));
  assert.ok(result.includes('.page{width:1080px;background:#9B0303}'));
  assert.ok(result.includes('<h1>财经日报</h1>'));
  assert.ok(result.includes(HTML_PREVIEW_POLICY));
  assert.equal((result.match(/http-equiv="Content-Security-Policy"/g) || []).length, 1);
  for (const blocked of [/<script/i, /<iframe/i, /<form/i, /<object/i, /<base/i, /<link/i, /<set[ >]/i, /onload=/i, /onerror=/i, /srcset=/i, /https:\/\/example\.invalid/i, /javascript:/i]) assert.doesNotMatch(result, blocked);
  assert.match(result, /href="#section"/);
});

test('HTML preview allows embedded raster images without admitting SVG data documents or encoded event attributes', async () => {
  const {previewHtml} = await model;
  const result = previewHtml('<main><img src="data:image/png;base64,aGVsbG8="><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="//example.invalid/x"><a href="&#x68;ttps://example.invalid" ping="https://example.invalid/p">链接</a><h2>正文</h2></main>');
  assert.match(result, /src="data:image\/png;base64,aGVsbG8="/);
  assert.doesNotMatch(result, /svg\+xml|example\.invalid|ping=/);
  assert.match(result, /<h2>正文<\/h2>/);
});

test('collection previews choose the declared main format before metadata and safely encode recursive member names', async () => {
  const {preferredCollectionEntry, memberContentUrl, safeMemberName, previewKind} = await types;
  const files = [{name:'metadata.json'}, {name:'notes/readme.md'}, {name:'片段/part 1.srt'}, {name:'images/chart.png'}];
  assert.equal(preferredCollectionEntry(files, 'srt'), '片段/part 1.srt');
  assert.equal(preferredCollectionEntry(files, 'md'), 'notes/readme.md');
  assert.equal(preferredCollectionEntry(files, 'unknown'), 'notes/readme.md');
  assert.equal(preferredCollectionEntry([{name:'metadata.json'}], 'md'), 'metadata.json');
  assert.equal(memberContentUrl('/content', '片段/part 1.srt'), '/content?file=%E7%89%87%E6%AE%B5%2Fpart%201.srt');
  for (const name of ['../file.md','a/../../file.md','/file.md','C:/file.md','a\\file.md','a//file.md','a/./file.md','a\0.md']) assert.equal(safeMemberName(name), null);
  assert.equal(previewKind('nested/文稿.MD'), 'markdown');
  assert.equal(previewKind('nested/site.HTML'), 'html');
  assert.equal(previewKind('nested/video.mp4'), 'video');
});

test('Markdown links and images stay within the collection while unsafe schemes and automatic remote images are rejected', async () => {
  const {markdownUrl} = await types;
  const context = {base:'/api/canvas/projects/p/assets/a/content', entry:'notes/readme.md', collection:true};
  assert.equal(markdownUrl('../images/chart.png', {...context, image:true}), `${context.base}?file=images%2Fchart.png`);
  assert.equal(markdownUrl('../../outside.md', context), undefined);
  assert.equal(markdownUrl('%2e%2e/%2e%2e/outside.md', context), undefined);
  assert.equal(markdownUrl('javascript:alert(1)', context), undefined);
  assert.equal(markdownUrl('data:text/html;base64,YmFk', context), undefined);
  assert.equal(markdownUrl('file:///C:/secret.txt', context), undefined);
  assert.equal(markdownUrl('https://example.invalid/pixel', {...context, image:true}), undefined);
  assert.equal(markdownUrl('https://example.invalid/report', context), 'https://example.invalid/report');
  assert.equal(markdownUrl('data:image/png;base64,aGVsbG8=', {...context, image:true}), 'data:image/png;base64,aGVsbG8=');
});

test('HTML frame sizing fits fixed-width long pages and keeps zoomed automatic pages within their available viewport', async () => {
  const {htmlPreviewLayout} = await model;
  const fixed = htmlPreviewLayout({width:800,height:600,designWidth:'1080',zoom:1});
  assert.equal(fixed.pageWidth,1080);
  assert.equal(fixed.width,800);
  assert.equal(fixed.pageHeight * fixed.scale,600);
  const zoomed = htmlPreviewLayout({width:800,height:600,designWidth:'auto',zoom:0.5});
  assert.equal(zoomed.pageWidth,1600);
  assert.equal(zoomed.scale,0.5);
  assert.equal(zoomed.width,800);
  const fallback = htmlPreviewLayout({width:NaN,height:0,designWidth:'bad',zoom:Infinity});
  assert.ok(Object.values(fallback).every(value=>Number.isFinite(value)&&value>0));
});
