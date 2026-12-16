const DEFAULT_COS_PREFIX = 'liveworkflow/canvas';
function normalizeCosPrefix(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 400) throw Object.assign(new Error('COS 目录需为不超过 400 字节的相对目录'), {status: 400});
  const prefix = value.trim().replace(/\/+$/, '');
  if (!prefix || /[\\:\u0000-\u001f\u007f]/.test(prefix) || prefix.split('/').some(part => !part || part === '.' || part === '..')) {
    throw Object.assign(new Error('COS 目录不能包含空层级、绝对路径或上级目录'), {status: 400});
  }
  return prefix;
}
module.exports = {DEFAULT_COS_PREFIX, normalizeCosPrefix};
