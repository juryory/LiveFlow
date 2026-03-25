/**
 * 将 Markdown 文章渲染为可预览的 HTML 文件
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

const escapeHtml = (value) => {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const renderInline = (text) => {
  let html = escapeHtml(text);
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/`(.+?)`/g, '<code>$1</code>');
  return html;
};

const markdownToHtml = (markdown) => {
  const blocks = String(markdown || '').trim().split(/\n\s*\n/);

  const rendered = blocks.map((block) => {
    const lines = block.split('\n');

    if (lines.every((line) => /^>\s?/.test(line))) {
      return `<blockquote>${lines.map((line) => `<p>${renderInline(line.replace(/^>\s?/, ''))}</p>`).join('')}</blockquote>`;
    }

    if (lines.every((line) => /^-\s+/.test(line))) {
      return `<ul>${lines.map((line) => `<li>${renderInline(line.replace(/^-\s+/, ''))}</li>`).join('')}</ul>`;
    }

    const heading = block.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      return `<h${level}>${renderInline(heading[2])}</h${level}>`;
    }

    return lines.map((line) => `<p>${renderInline(line)}</p>`).join('');
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>公众号文章</title>
  <style>
    body { margin: 0; font-family: "PingFang SC", "Microsoft YaHei", sans-serif; background: #f5f5f5; color: #222; }
    main { max-width: 820px; margin: 0 auto; padding: 40px 20px 64px; }
    article { background: #fff; border-radius: 18px; padding: 36px 28px; box-shadow: 0 10px 30px rgba(0,0,0,0.06); }
    h1, h2, h3, h4, h5, h6 { line-height: 1.45; color: #111; }
    p, li { font-size: 16px; line-height: 1.9; }
    blockquote { margin: 20px 0; padding: 8px 18px; border-left: 4px solid #1d4ed8; background: #eff6ff; color: #1e3a8a; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 6px; }
    ul { padding-left: 20px; }
  </style>
</head>
<body>
  <main>
    <article>
      ${rendered}
    </article>
  </main>
</body>
</html>`;
};

const renderArticleHtml = (markdownPath, htmlPath, taskId = null) => {
  logger.step('渲染HTML', 'start', taskId);
  const markdown = fs.readFileSync(markdownPath, 'utf8');
  const html = markdownToHtml(markdown);
  ensureDir(path.dirname(htmlPath));
  fs.writeFileSync(htmlPath, html, 'utf8');
  logger.step('渲染HTML', 'complete', taskId);
  logger.success(`HTML 已保存: ${htmlPath}`, taskId);
  return htmlPath;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 13_render_html.js <Markdown文件> <HTML输出文件>');
    process.exit(1);
  }

  try {
    const result = renderArticleHtml(args[0], args[1]);
    console.log(`HTML 文件: ${result}`);
    process.exit(0);
  } catch (err) {
    console.error(`错误: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  renderArticleHtml,
  markdownToHtml
};
