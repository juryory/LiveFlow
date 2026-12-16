export const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
export function stamp(ms) {
  return [Math.floor(ms/3600000), Math.floor(ms/60000)%60, Math.floor(ms/1000)%60]
    .map(n => String(n).padStart(2,'0')).join(':') + '.' + String(Math.round(ms)%1000).padStart(3,'0');
}
export function parseTime(value) {
  const parts = /^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value.trim());
  if (!parts) throw new Error('时间格式应为 00:00:00.000');
  return +parts[1]*3600000 + +parts[2]*60000 + +parts[3]*1000 + +parts[4];
}
export function readSrt(source) {
  return source.trim().replace(/\r/g,'').split(/\n[ \t]*\n+/).map((block,i) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const [start,end] = lines.shift().split(/\s*-->\s*/);
    if (!end) throw new Error('第 ' + (i+1) + ' 条字幕的时间码无效');
    return {start:parseTime(start), end:parseTime(end), text:lines.join('\n')};
  });
}
export function exportSrt(rows) {
  const time = ms => stamp(ms).replace('.',',');
  return rows.map(({start,end,text},i) => [i+1,time(start)+' --> '+time(end),text.trim()].join('\n')).join('\n\n')+'\n';
}
export function issue(rows,i) {
  const {start,end,text} = rows[i];
  if (!text.trim() || /\n\s*\n/.test(text.trim())) return '请填写字幕并移除空行';
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) return '结束时间应晚于开始时间';
  if (i && rows[i-1].end > start) return '与上一条字幕重叠';
  return '';
}
export function splitCue(cue, caret, playhead) {
  const letters = Array.from(cue.text);
  if (letters.length < 2 || cue.end-cue.start < 2) throw new Error('当前字幕过短，无法分割');
  const inside = playhead > cue.start && playhead < cue.end;
  const ratio = inside ? (playhead-cue.start)/(cue.end-cue.start) : 0.5;
  const cut = caret > 0 && caret < cue.text.length ? caret : letters.slice(0,clamp(Math.round(letters.length*ratio),1,letters.length-1)).join('').length;
  const left = cue.text.slice(0,cut).trim(), right = cue.text.slice(cut).trim();
  if (!left || !right) throw new Error('请选择文字中间的分割位置');
  const time = inside ? playhead : clamp(cue.start+Math.round((cue.end-cue.start)*cut/cue.text.length),cue.start+1,cue.end-1);
  return [{start:cue.start,end:time,text:left},{start:time,end:cue.end,text:right}];
}
export function dragCue(rows, index, mode, delta, duration) {
  const cue = rows[index], min = rows[index-1]?.end ?? 0, max = rows[index+1]?.start ?? duration;
  const {start,end} = cue;
  if (mode === 'start') return {...cue,start:clamp(start+delta,min,end-1)};
  if (mode === 'end') return {...cue,end:clamp(end+delta,start+1,max)};
  const shift = clamp(delta,min-start,max-end);
  return {...cue,start:start+shift,end:end+shift};
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh',{granularity:'grapheme'}) : null;
// Keep offsets in UTF-16 for String.slice and the native textarea selection.
export function measureCue(text,limit) {
  let count=0, offset=0, end=text.length;
  const complex=segmenter && /[\p{M}\u200d\u{10000}-\u{10ffff}]/u.test(text);
  const units=complex ? segmenter.segment(text) : text;
  for (const unit of units) {
    const part=complex ? unit.segment : unit;
    if (!/^\s+$/u.test(part) && ++count===limit+1) end=offset;
    offset+=part.length;
  }
  return {count,end};
}
