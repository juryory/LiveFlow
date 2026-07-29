/**
 * 生成 HTML 长图：以「公众号文章2」为素材，参照固定的参考网页风格，
 * 让文本大模型产出一份单文件 HTML 长图（公众号长图网页）。
 * 提示词：agent/HTML提示词.md    风格参考：agent/HTML参考网页.html
 */

const fs = require('fs');
const path = require('path');
const { callAI, loadPrompt } = require('./06_gen_summary');
const config = require('../config');
const logger = require('../utils/logger');
const { ensureDir } = require('../utils/helpers');

// 风格参考网页固定放在 agent/ 下，换风格直接替换该文件即可
const REFERENCE_HTML_PATH = path.join(__dirname, '..', 'agent', 'HTML参考网页.html');

// 模型有时会把 HTML 包在 ```html ... ``` 代码围栏里，落盘前剥掉，保证是纯 HTML
// 删除平台专有件：x-dc 脚本(<script type="text/x-dc" ...>)、support.js 脚本、
// <x-dc>/<helmet> 包裹层。参考网页与模型输出都用它清洗。
const stripPlatformArtifacts = (html) => {
  return String(html || '')
    .replace(/<script\b[^>]*\btype=["']text\/x-dc["'][^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*x-dc[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*support\.js[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?x-dc\b[^>]*>/gi, '')
    .replace(/<\/?helmet\b[^>]*>/gi, '');
};

// 清洗模型输出为纯 HTML：
// 1) 若被 ```html ... ``` 围栏包裹，提取围栏内内容（自动丢弃围栏外的杂物，
//    如模型跟在结尾围栏之后追加的 x-dc 平台脚本）；无成对围栏时删掉孤立的 ``` 行；
// 2) 再兜底删除任何平台专有脚本/包裹层。
const cleanHtmlOutput = (text) => {
  let s = String(text || '').trim();
  const fenced = s.match(/```(?:html)?[ \t]*\n?([\s\S]*?)\n?```/i);
  if (fenced) {
    s = fenced[1].trim();
  } else {
    s = s.replace(/^[ \t]*```(?:html)?[ \t]*$/gim, '').trim();
  }
  return stripPlatformArtifacts(s).trim();
};

// 清洗参考网页里的平台专有物，只保留对风格有意义的结构与内联样式，
// 避免模型把这些无用件照抄进输出。
const sanitizeReference = (html) => stripPlatformArtifacts(html).trim();

const generateHtmlArticle = async (article2Path, outputPath, taskId = null) => {
  logger.step('生成HTML长图', 'start', taskId);

  if (!fs.existsSync(article2Path)) {
    throw new Error(`找不到公众号文章2文件: ${article2Path}`);
  }

  const prompt = loadPrompt('HTML提示词');
  const article = fs.readFileSync(article2Path, 'utf8');

  let reference = '';
  if (fs.existsSync(REFERENCE_HTML_PATH)) {
    reference = sanitizeReference(fs.readFileSync(REFERENCE_HTML_PATH, 'utf8'));
  } else {
    logger.warn(`未找到 HTML 参考网页(${REFERENCE_HTML_PATH})，本次不带风格参考生成`, taskId);
  }

  // prompt 作为 system 指令；content 里同时给出风格参考网页与文章素材
  const content = [
    '【风格参考网页】严格沿用其视觉体系（配色 / 字体 / 卡片样式 / 表格样式 / 图标风格 / 编号板块布局），不要另起一套风格：',
    '```html',
    reference || '（无参考文件，请按提示词自行把握红白信息图风格）',
    '```',
    '',
    '【文章素材】内容全部来自下面这篇文章，由你提炼成长图（不要照搬整段）：',
    article
  ].join('\n');

  logger.info(`HTML长图输入：文章 ${article.length} 字，参考网页 ${reference.length} 字`, taskId);

  try {
    const html = await callAI(prompt, content, 'htmlArticle', {
      streamToConsole: true,
      streamLabel: 'HTML长图流式输出',
      maxTokens: config.ai.htmlMaxTokens,
      taskId
    });

    const cleaned = cleanHtmlOutput(html);
    if (!cleaned || !/<[a-z!][\s\S]*>/i.test(cleaned)) {
      throw new Error('模型未返回有效 HTML 内容');
    }

    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, cleaned, 'utf8');
    logger.step('生成HTML长图', 'complete', taskId);
    logger.success(`已保存 ${outputPath}`, taskId);
    return outputPath;
  } catch (err) {
    logger.step('生成HTML长图', 'fail', taskId);
    logger.error(`生成失败: ${err.message}`, taskId);
    throw err;
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node 16_gen_html_article.js <公众号文章2文件> <HTML输出文件>');
    process.exit(1);
  }

  generateHtmlArticle(args[0], args[1])
    .then((filePath) => {
      console.log(`HTML长图文件: ${filePath}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`错误: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  generateHtmlArticle
};
