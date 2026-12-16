const imageFormats = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']);
const videoFormats = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv']);
const audioFormats = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']);
export function previewKind(name, fallback = '') {
  const extension = String(name || '').split(/[\\/]/).pop().split('.').pop().toLowerCase();
  if (extension === 'md' || extension === 'markdown') return 'markdown';
  if (extension === 'html' || extension === 'htm') return 'html';
  if (imageFormats.has(extension)) return 'image';
  if (videoFormats.has(extension)) return 'video';
  if (audioFormats.has(extension)) return 'audio';
  if (['txt', 'srt', 'json', 'vtt', 'csv', 'log'].includes(extension)) return 'text';
  return fallback === 'document' ? 'text' : fallback === 'webpage' ? 'html' : fallback || 'unsupported';
}
export function preferredCollectionEntry(entries = [], format = '') {
  const files = entries.filter(file => safeMemberName(file.name));
  const formats = format === 'md' ? ['md', 'markdown'] : [String(format).toLowerCase()];
  return files.find(file => formats.some(extension => extension && file.name.toLowerCase().endsWith(`.${extension}`)))?.name
    || files.find(file => file.name.split('/').pop().toLowerCase() !== 'metadata.json' && previewKind(file.name) !== 'unsupported')?.name
    || files[0]?.name || '';
}
export function safeMemberName(name) {
  if (typeof name !== 'string' || !name || /[\\\x00-\x1f:]/.test(name) || name.startsWith('/')) return null;
  return name.split('/').every(part => part && part !== '.' && part !== '..') ? name : null;
}
export function memberContentUrl(base, name) {
  const safe = safeMemberName(name);
  return safe ? `${base}?file=${encodeURIComponent(safe)}` : null;
}
const rasterData = value => /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,[a-z0-9+/=\s]+$/i.test(value);
function relativeMember(value, currentEntry) {
  let decoded;
  try {decoded = decodeURIComponent(value.split(/[?#]/)[0]);} catch {return null;}
  if (!decoded || decoded.startsWith('/') || /[\\:\x00-\x1f]/.test(decoded)) return null;
  const parts = currentEntry ? currentEntry.split('/').slice(0, -1) : [];
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {if (!parts.length) return null; parts.pop();}
    else parts.push(part);
  }
  return safeMemberName(parts.join('/'));
}
export function markdownUrl(value, {base, entry, collection = false, image = false} = {}) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (image && rasterData(text)) return text;
  if (!image && /^#[^\s]*$/.test(text)) return text;
  if (!image && /^(?:https?:|mailto:)/i.test(text)) {
    try {const parsed = new URL(text); if (!parsed.username && !parsed.password) return parsed.href;} catch {return undefined;}
  }
  if (collection && base) {
    const member = relativeMember(text, entry);
    if (member) return memberContentUrl(base, member);
  }
  return undefined;
}
