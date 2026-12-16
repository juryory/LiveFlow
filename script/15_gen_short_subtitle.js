/**
 * 短视频逐字稿
 * 以 ASR 产出的 SRT 为输入，将每条字幕软切为 ≤16 字的短句，
 * 优先在句末/句中标点、语气连接词处断句，最后在词/语素边界兜底。
 * 输出：带时间戳的 SRT 字幕文件（可直接导入剪映/Capcut 作字幕轨）。
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const { parseSrt, toSrtTime, ensureDir, getBaseName } = require('../utils/helpers');

const DEFAULT_MAX_CHARS = 16;
const MIN_CHUNK = 4;

const SENT_END_PUNCT = new Set(['。', '！', '？', '!', '?', '…', '；', ';']);
const MID_PUNCT = new Set(['，', '、', '：', ',', ':', '—', '·', '~']);
const PARTICLES = new Set(['的', '了', '吧', '啊', '呢', '嗯', '哦', '呀', '嘛', '哈', '喽', '诶']);

// 输出逐字稿时要剥离的标点（软切仍会借助这些符号判断语义边界）
const STRIP_PUNCT = new Set([
  '。', '！', '？', '!', '?', '…', '；', ';',
  '，', '、', '：', ',', ':', '—', '–', '·', '~',
  '“', '”', '‘', '’', '"', '\'', '`',
  '「', '」', '『', '』', '（', '）', '(', ')',
  '《', '》', '【', '】', '[', ']', '{', '}',
  '.', '-'
]);

const LEADING_WORDS = [
  '然后', '但是', '所以', '因为', '如果', '不过', '而且', '其实', '就是', '当然',
  '那么', '那就', '这样', '比如', '另外', '首先', '其次', '最后', '或者',
  '反正', '然而', '因此', '总之', '接下来', '另一方面', '换句话说', '也就是说',
  '举个例子', '也就是', '其实呢', '这个', '那个'
];

const CJK_RE = /[㐀-鿿]/;

const charCount = (text) => Array.from(String(text || '')).length;

const stripPunctuation = (text) => Array.from(String(text || ''))
  .filter((c) => !STRIP_PUNCT.has(c))
  .join('')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * 在字符数组中寻找最佳切点，返回切分后 LEFT 段长度（即 cut 索引，chars[0..cut-1] 归左）。
 * 按优先级：句末标点 > 句中标点 > 连接词边界 > 空白/中英过渡 > 硬切。
 */
const findCut = (chars, limit, min) => {
  const upper = Math.min(limit, chars.length);
  const lower = Math.min(Math.max(min, 1), upper);

  for (let i = upper - 1; i >= lower - 1; i -= 1) {
    if (SENT_END_PUNCT.has(chars[i])) return i + 1;
  }

  for (let i = upper - 1; i >= lower - 1; i -= 1) {
    if (MID_PUNCT.has(chars[i])) return i + 1;
  }

  for (let start = upper; start >= lower; start -= 1) {
    for (const word of LEADING_WORDS) {
      const w = Array.from(word);
      if (start + w.length > chars.length) continue;
      let match = true;
      for (let k = 0; k < w.length; k += 1) {
        if (chars[start + k] !== w[k]) { match = false; break; }
      }
      if (match && start > 0) return start;
    }
  }

  for (let i = upper - 1; i >= lower - 1; i -= 1) {
    if (PARTICLES.has(chars[i])) return i + 1;
  }

  for (let i = upper - 1; i >= lower - 1; i -= 1) {
    if (chars[i] === ' ' || chars[i] === '\t') return i + 1;
  }

  for (let i = upper - 1; i >= Math.max(lower, 1); i -= 1) {
    const cur = CJK_RE.test(chars[i]);
    const prev = CJK_RE.test(chars[i - 1]);
    if (cur !== prev) return i;
  }

  return upper;
};

/**
 * 将一段文本按 ≤limit 软切为多段，不会硬生生截断标点/连接词。
 * @param {string} text
 * @param {number} limit
 * @returns {string[]}
 */
const softSplit = (text, limit = DEFAULT_MAX_CHARS) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const chars = Array.from(clean);
  if (chars.length <= limit) return [clean];

  const out = [];
  let remaining = chars;

  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      const last = remaining.join('').trim();
      if (last) out.push(last);
      break;
    }

    let cut = findCut(remaining, limit, MIN_CHUNK);
    if (cut <= 0 || cut > remaining.length) {
      cut = Math.min(limit, remaining.length);
    }

    const left = remaining.slice(0, cut).join('').trim();
    if (left) out.push(left);
    remaining = remaining.slice(cut);

    while (remaining.length > 0 && (remaining[0] === ' ' || remaining[0] === '\t')) {
      remaining = remaining.slice(1);
    }
  }

  return out;
};

/**
 * 将原始字幕的一段时间按字符数加权分配到各软切分块上。
 */
const redistributeTime = (subtitle, chunks) => {
  const total = chunks.reduce((acc, c) => acc + charCount(c), 0);
  if (total === 0) return [];

  const duration = Math.max(0, subtitle.endTime - subtitle.startTime);
  let cursor = subtitle.startTime;

  return chunks.map((text, idx) => {
    const weight = charCount(text) / total;
    const chunkDuration = duration * weight;
    const startTime = cursor;
    const endTime = idx === chunks.length - 1
      ? subtitle.endTime
      : cursor + chunkDuration;
    cursor = endTime;
    return { startTime, endTime, text };
  });
};

const splitSubtitles = (subtitles, limit = DEFAULT_MAX_CHARS) => {
  const out = [];
  for (const sub of subtitles) {
    const chunks = softSplit(sub.text, limit)
      .map(stripPunctuation)
      .filter(Boolean);
    if (chunks.length === 0) continue;
    if (chunks.length === 1) {
      out.push({ startTime: sub.startTime, endTime: sub.endTime, text: chunks[0] });
    } else {
      out.push(...redistributeTime(sub, chunks));
    }
  }
  return out.map((item, idx) => ({ index: idx + 1, ...item }));
};

const generateSrtContent = (items) => {
  return items
    .map((s, i) => `${i + 1}\n${toSrtTime(s.startTime)} --> ${toSrtTime(s.endTime)}\n${s.text}`)
    .join('\n\n');
};

/**
 * 生成短视频逐字稿（≤16字/行，软切）。
 * @param {string} srtPath 原始 ASR 字幕路径
 * @param {string} outputPath 输出 SRT 路径
 * @param {string|null} taskId
 * @returns {string}
 */
const generateShortSubtitle = (srtPath, outputPath, taskId = null, options = {}) => {
  logger.step('短视频逐字稿', 'start', taskId);

  if (!fs.existsSync(srtPath)) {
    throw new Error(`字幕文件不存在: ${srtPath}`);
  }

  const content = fs.readFileSync(srtPath, 'utf8');
  const subtitles = parseSrt(content);

  if (subtitles.length === 0) {
    throw new Error('字幕文件为空');
  }

  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  if (!Number.isInteger(maxChars) || maxChars < 4 || maxChars > 80) throw new Error('每行最多字数必须是 4 至 80 的整数');
  const split = splitSubtitles(subtitles, maxChars);
  if (split.length === 0) {
    throw new Error('软切后未产生任何字幕');
  }

  ensureDir(path.dirname(outputPath));
  fs.writeFileSync(outputPath, `${generateSrtContent(split)}\n`, 'utf8');

  logger.step('短视频逐字稿', 'complete', taskId);
  logger.success(`短视频字幕已保存（${split.length} 条）: ${outputPath}`, taskId);
  return outputPath;
};

if (require.main === module) {
  const { runCli } = require('../utils/cliBootstrap');
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node 15_gen_short_subtitle.js <SRT文件路径> [输出路径]');
    process.exit(1);
  }

  const srtPath = args[0];
  const outputPath = args[1] || path.join(
    path.dirname(srtPath),
    `${getBaseName(srtPath)}-短视频字幕.srt`
  );

  runCli(async () => {
    generateShortSubtitle(srtPath, outputPath);
    console.log(`短视频字幕: ${outputPath}`);
  });
}

module.exports = {
  generateShortSubtitle,
  splitSubtitles,
  softSplit,
  findCut,
  DEFAULT_MAX_CHARS
};
