/**
 * 生图尺寸校验（依据 OpenAI gpt-image 官方约束）
 * ------------------------------------------------------------------
 * gpt-image-2 支持任意 宽x高，但必须同时满足：
 *   · 宽、高都能被 16 整除；
 *   · 宽高比在 1:3 ~ 3:1 之间；
 *   · 不超过最大分辨率 3840x2160（长边≤3840、短边≤2160）；
 *   · 每边不小于 256。
 * 另放行特殊值 auto（由模型自动决定尺寸）。
 * 标准尺寸 1024x1024 / 1536x1024 / 1024x1536 天然满足上述规则，无需特判。
 */

const STEP = 16;
const MIN_EDGE = 256;
const MAX_LONG = 3840;
const MAX_SHORT = 2160;

// 常用预设（供 UI 提示 / 下拉）
const IMAGE_SIZE_PRESETS = [
  'auto',
  '1024x1024', // 1:1 方形
  '1024x1536', // 2:3 竖版（标准）
  '1536x1024', // 3:2 横版（标准）
  '720x1680', // 9:21 竖版（非实验档）
  '864x2016' // 9:21 竖版（实验档，更大）
];

const DEFAULT_IMAGE_SIZE = '1024x1024';

/**
 * 校验并归一化一个尺寸字符串。
 * @param {string} raw 用户输入，如 '1024x1536' / 'AUTO' / '864 x 2016'
 * @returns {{ ok: boolean, value?: string, error?: string }}
 *   ok=true 时 value 为归一化结果（小写 auto，或 `${w}x${h}`）。
 */
function validateImageSize(raw) {
  const value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!value) return { ok: false, error: '尺寸不能为空' };
  if (value === 'auto') return { ok: true, value: 'auto' };

  const m = value.match(/^(\d+)\s*x\s*(\d+)$/);
  if (!m) return { ok: false, error: '格式应为「宽x高」（如 1024x1536）或 auto' };

  const w = parseInt(m[1], 10);
  const h = parseInt(m[2], 10);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    return { ok: false, error: '宽和高必须是正整数' };
  }
  if (w % STEP !== 0 || h % STEP !== 0) {
    return { ok: false, error: `宽和高都必须能被 ${STEP} 整除（${w}x${h} 不满足）` };
  }
  if (w < MIN_EDGE || h < MIN_EDGE) {
    return { ok: false, error: `宽和高都不能小于 ${MIN_EDGE}` };
  }
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  if (long > MAX_LONG || short > MAX_SHORT) {
    return { ok: false, error: `超出上限：长边≤${MAX_LONG}、短边≤${MAX_SHORT}（即最大 3840x2160）` };
  }
  // 宽高比须在 1:3 ~ 3:1 之间（含端点，留一点浮点余量）
  const ratio = w / h;
  if (ratio < (1 / 3) - 1e-9 || ratio > 3 + 1e-9) {
    return { ok: false, error: '宽高比必须在 1:3 ~ 3:1 之间' };
  }
  return { ok: true, value: `${w}x${h}` };
}

/**
 * 取一个合法尺寸；非法则回退到 fallback（默认 1024x1024），永不抛错。
 * 供运行时读取配置用——即使库里存了脏值也不至于让生图崩掉。
 */
function normalizeImageSize(raw, fallback = DEFAULT_IMAGE_SIZE) {
  const res = validateImageSize(raw);
  if (res.ok) return res.value;
  const fb = validateImageSize(fallback);
  return fb.ok ? fb.value : DEFAULT_IMAGE_SIZE;
}

module.exports = {
  validateImageSize,
  normalizeImageSize,
  IMAGE_SIZE_PRESETS,
  DEFAULT_IMAGE_SIZE
};
