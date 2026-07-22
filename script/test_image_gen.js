/**
 * 生图独立测试脚本（零依赖版）
 * ------------------------------------------------------------------
 * 目的：绕开工作流、数据库、重试，用你填在 .env 里的中转站配置单发一次生图请求，
 *       把原始结果（成功则存图；失败则打印 HTTP 状态码、响应体、CF-Ray、耗时）
 *       全部暴露出来，定位 524 / 502 等网关问题到底出在哪。
 *
 * 特点：只用 Node 自带的 fetch，不 require 项目里任何模块，不需要 node_modules，
 *       本地/服务器都能直接 `node script/test_image_gen.js` 跑。
 *
 * 用法：
 *   1) 编辑 script/生图测试.env，填入中转站 baseUrl / apiKey / 模型。
 *   2) 把「生图文章」内容整段粘贴进 script/生图测试输入.md（覆盖占位说明）。
 *   3) 运行：  node script/test_image_gen.js
 *      可选参数：
 *        node script/test_image_gen.js 别的输入.md        # 指定输入文件
 *        node script/test_image_gen.js --env=别的.env      # 指定配置文件
 *        node script/test_image_gen.js --no-prefix         # 强制不加前缀（覆盖 env）
 *
 * 请求与正式流程逐字一致：
 *   openai 协议 → POST {baseUrl}/images/generations  body:{model,prompt,n:1,size}
 *   gemini 协议 → POST {baseUrl}/models/{model}:generateContent?key=...
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_ENV = path.join(__dirname, '生图测试.env');
const DEFAULT_INPUT = path.join(__dirname, '生图测试输入.md');
const OUTPUT_DIR = path.join(__dirname, '..', 'upload', '_image_test');
const IMAGE_ARTICLE_PROMPT_PREFIX = '图片比例9:21，红白配色';

// —— 极简 .env 解析（不依赖 dotenv）——
const parseEnvFile = (file) => {
  const env = {};
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
};

const parseArgs = (argv) => {
  const opts = { env: DEFAULT_ENV, input: DEFAULT_INPUT, forceNoPrefix: false };
  for (const arg of argv) {
    if (arg === '--no-prefix') opts.forceNoPrefix = true;
    else if (arg.startsWith('--env=')) opts.env = resolvePath(arg.slice('--env='.length));
    else if (arg.startsWith('--')) { /* 忽略未知开关 */ }
    else if (arg.trim()) opts.input = resolvePath(arg);
  }
  return opts;
};

const resolvePath = (p) => (path.isAbsolute(p) ? p : path.join(process.cwd(), p));
const trimBaseUrl = (u) => String(u || '').trim().replace(/\/+$/, '');
const maskKey = (key) => {
  const s = String(key || '');
  if (!s) return '(空)';
  return s.length <= 8 ? '****' : `${s.slice(0, 4)}…${s.slice(-4)}`;
};
const isDataUri = (v) => typeof v === 'string' && v.startsWith('data:');

// 把响应头里对判读网关问题有用的字段挑出来
const pickHeaders = (headers) => {
  const out = {};
  for (const name of ['server', 'cf-ray', 'cf-cache-status', 'content-type']) {
    const v = headers.get(name);
    if (v) out[name] = v;
  }
  return out;
};

// 统一的失败判读提示
const printDiagnosis = () => {
  console.error('---------------------------------------------------');
  console.error('判读提示：');
  console.error('  · 耗时 ~100 秒、状态 524/502、响应头带 cf-ray → 中转站前 Cloudflare 网关超时，');
  console.error('    客户端调什么超时都拦不住，需换不走此网关限制 / 出图更快(<100s) 的服务商。');
  console.error('  · 耗时接近 IMG_TIMEOUT_MS 且是 AbortError/无状态 → 才是你自己的客户端超时。');
  console.error('  · 4xx（400/401/429 等）→ 模型名/鉴权/额度问题，与网关超时无关，看响应体。');
  console.error('==================================================');
};

const readWithTimeout = async (url, init, timeoutMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

// —— OpenAI 兼容协议 ——
const requestOpenAI = async (env, prompt, timeoutMs) => {
  const url = `${trimBaseUrl(env.IMG_BASE_URL)}/images/generations`;
  const res = await readWithTimeout(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.IMG_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: env.IMG_MODEL,
      prompt,
      n: 1,
      size: env.IMG_SIZE || '1024x1024'
    })
  }, timeoutMs);
  return { res, url };
};

const extractOpenAIImage = (data) => {
  const image = data && data.data && data.data[0];
  if (image && image.url) return image.url;
  if (image && image.b64_json) return `data:image/png;base64,${image.b64_json}`;
  return null;
};

// —— Gemini 协议 ——
const requestGemini = async (env, prompt, timeoutMs) => {
  const base = trimBaseUrl(env.IMG_BASE_URL);
  const url = `${base}/models/${encodeURIComponent(env.IMG_MODEL)}:generateContent?key=${encodeURIComponent(env.IMG_API_KEY)}`;
  const res = await readWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: `${prompt}\n\n请输出图片结果。` }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
    })
  }, timeoutMs);
  return { res, url };
};

const extractGeminiImage = (data) => {
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const inline = parts.find((p) => (p.inlineData && p.inlineData.data) || (p.inline_data && p.inline_data.data));
  if (inline && inline.inlineData && inline.inlineData.data) {
    return `data:${inline.inlineData.mimeType || 'image/png'};base64,${inline.inlineData.data}`;
  }
  if (inline && inline.inline_data && inline.inline_data.data) {
    return `data:${inline.inline_data.mimeType || 'image/png'};base64,${inline.inline_data.data}`;
  }
  return null;
};

const saveImage = async (result, timeoutMs) => {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const outPath = path.join(OUTPUT_DIR, `test_${Date.now()}.png`);
  if (isDataUri(result)) {
    fs.writeFileSync(outPath, Buffer.from(result.split(',')[1] || '', 'base64'));
    return outPath;
  }
  // 返回的是 URL：下载下来
  const res = await readWithTimeout(result, {}, timeoutMs);
  if (!res.ok) throw new Error(`下载返回的图片 URL 失败：HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  return outPath;
};

const main = async () => {
  const opts = parseArgs(process.argv.slice(2));

  console.log('==================== 生图独立测试（零依赖）====================');

  if (!fs.existsSync(opts.env)) {
    console.error(`✗ 找不到配置文件：${opts.env}\n  请先编辑 script/生图测试.env 填入中转站信息。`);
    process.exit(1);
  }
  const env = parseEnvFile(opts.env);
  const missing = ['IMG_BASE_URL', 'IMG_API_KEY', 'IMG_MODEL'].filter((k) => !String(env[k] || '').trim());
  if (missing.length) {
    console.error(`✗ 配置缺失：${missing.join(', ')}\n  请在 ${opts.env} 里补全。`);
    process.exit(1);
  }

  if (!fs.existsSync(opts.input)) {
    console.error(`✗ 找不到输入文件：${opts.input}\n  请把生图文章内容粘贴进去。`);
    process.exit(1);
  }
  const content = fs.readFileSync(opts.input, 'utf8').trim();
  if (!content || content.startsWith('<!--')) {
    console.error('✗ 输入文件为空或仍是占位内容，请把生图文章正文粘贴进 script/生图测试输入.md。');
    process.exit(1);
  }

  const protocol = String(env.IMG_PROTOCOL || 'openai').trim().toLowerCase();
  const usePrefix = !opts.forceNoPrefix && String(env.IMG_PREFIX ?? '1').trim() !== '0';
  const prompt = usePrefix ? `${IMAGE_ARTICLE_PROMPT_PREFIX}\n\n${content}` : content;
  const timeoutMs = parseInt(env.IMG_TIMEOUT_MS, 10) > 0 ? parseInt(env.IMG_TIMEOUT_MS, 10) : 600000;

  console.log(`配置文件 : ${opts.env}`);
  console.log(`输入文件 : ${opts.input}`);
  console.log(`协议     : ${protocol}`);
  console.log(`baseUrl  : ${trimBaseUrl(env.IMG_BASE_URL)}`);
  console.log(`模型     : ${env.IMG_MODEL}`);
  console.log(`APIKey   : ${maskKey(env.IMG_API_KEY)}`);
  console.log(`加前缀   : ${usePrefix ? '是（' + IMAGE_ARTICLE_PROMPT_PREFIX + '）' : '否'}`);
  console.log(`提示词长度: ${prompt.length} 字   客户端超时: ${timeoutMs} ms`);
  console.log('-----------------------------------------------------------');
  console.log('发起请求中…（不重试，请求怎么回来就怎么打印）\n');

  const startedAt = Date.now();
  try {
    const { res, url } = protocol === 'gemini'
      ? await requestGemini(env, prompt, timeoutMs)
      : await requestOpenAI(env, prompt, timeoutMs);
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const headers = pickHeaders(res.headers);
    const rawBody = await res.text();

    console.log(`请求地址 : ${url}`);
    console.log(`HTTP     : ${res.status} ${res.statusText}`);
    console.log(`响应头   : ${JSON.stringify(headers)}`);
    if (headers['cf-ray']) console.log('           ↑ 含 cf-ray：请求确实经过 Cloudflare');
    console.log(`耗时     : ${elapsed}s`);

    if (!res.ok) {
      console.error(`\n✗ 失败：服务器返回错误状态`);
      console.error(`响应体   : ${rawBody.slice(0, 800)}${rawBody.length > 800 ? ' …(截断)' : ''}`);
      printDiagnosis();
      process.exit(2);
    }

    let data;
    try { data = JSON.parse(rawBody); } catch (_) {
      console.error('\n✗ 响应不是合法 JSON（可能是网关返回的 HTML 错误页）：');
      console.error(rawBody.slice(0, 800));
      printDiagnosis();
      process.exit(2);
    }

    const image = protocol === 'gemini' ? extractGeminiImage(data) : extractOpenAIImage(data);
    if (!image) {
      console.error('\n✗ 请求成功(200)但未从响应里解析出图片。原始响应片段：');
      console.error(rawBody.slice(0, 800));
      process.exit(2);
    }

    const outPath = await saveImage(image, timeoutMs);
    const sizeKB = (fs.statSync(outPath).size / 1024).toFixed(0);
    console.log(`\n✓ 成功：图片已保存`);
    console.log(`  ${outPath}  (${sizeKB} KB)`);
    console.log('===========================================================');
  } catch (err) {
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.error(`\n✗ 失败（耗时 ${elapsed}s）`);
    if (err.name === 'AbortError') {
      console.error(`  客户端超时：已等满 IMG_TIMEOUT_MS=${timeoutMs}ms 仍无响应而主动中断。`);
    } else {
      console.error(`  ${err.name}: ${err.message}`);
      if (err.cause) console.error(`  cause: ${err.cause.code || err.cause.message || err.cause}`);
    }
    printDiagnosis();
    process.exit(2);
  }
};

main().catch((err) => {
  console.error('未捕获异常：', err);
  process.exit(3);
});
