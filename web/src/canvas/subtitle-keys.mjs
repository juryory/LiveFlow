// Single-track timing operations use integer milliseconds and never overwrite adjacent cues.
export function timingEdit(rows, key, at, selected, duration, until) {
  const next = rows.slice();
  const result = index => ({rows:next, index});
  const right = rows.findIndex(row => row.end > at);
  const left = rows.findLastIndex(row => row.start < at);
  if (key === 'insert') {
    const i = right < 0 ? rows.length : right;
    const end = Math.min(until ?? at+2000, duration, rows[i]?.start ?? Infinity);
    if (end <= at) throw new Error('请把播放头移到字幕之间的空白处');
    next.splice(i,0,{start:at,end,text:''});
    return result(i);
  }
  if (key === 't') {
    const i = rows.findLastIndex(row => row.start+row.end <= at*2);
    if (i<0) throw new Error('请在两条字幕的中点之间设置衔接');
    next[i] = {...rows[i],end:at};
    if (rows[i+1]) next[i+1] = {...rows[i+1],start:at};
    else {
      if (at >= duration) throw new Error('已到音频末尾');
      next.push({start:at,end:Math.min(at+2000,duration),text:''});
      return result(i+1);
    }
    return result(i);
  }
  const start = key==='3' || key==='[';
  const i = key==='3' ? right : key==='4' ? left : selected;
  const row = rows[i];
  if (!row || at < (rows[i-1]?.end ?? 0) || at > (rows[i+1]?.start ?? duration)
    || (start ? at>=row.end : at<=row.start)) throw new Error('无法在此处设置边界，请检查字幕时长和相邻字幕');
  next[i] = {...row,[start?'start':'end']:at};
  return result(i);
}

export function jumpPoint(rows, at, direction, playing, shift, duration) {
  if (playing) return at + direction*(shift ? 5000 : 2000);
  const points = rows.flatMap(row => [row.start,row.end]);
  return direction > 0 ? points.find(ms=>ms>at) ?? duration : points.findLast(ms=>ms<at) ?? 0;
}

export const shortcuts = [
  ['时间轴 · 点击波形',[
    ['空格','播放或暂停'],['[ / ]','前后边界 · 播放时跳 2 秒，Shift 跳 5 秒'],
    ['← / →','微调播放头 1 像素，Shift 加速 10 倍'],['Enter','在空隙插入字幕，最长 2 秒'],
    ['1 / 2','悬停预览后点击，1 前段并入上一句，2 后段并入下一句'],['R','拖动框选字幕，支持合并和删除'],
    ['B','绑定选中句与下一句，再按解除'],
    ['按住 5 / 6','点击将前段移至绑定的上 / 下一句，保留时间'],
    ['3 / 4','将附近字幕的开始或结束设在播放头'],['T','调整两句交界，末句后继续打轴'],
    ['J / K','播放时按住打轴，松开结束，可交替'],['S','开关吸附'],['C','悬停预览分字，点击按播放头切割'],['A / V','回到选择工具，定位播放头所在字幕']
  ]],
  ['字幕块 · 点击字幕或列表',[
    ['Enter','编辑文字'],['Esc','取消选择，回到时间轴'],['Tab / Shift+Tab','下一条或上一条'],
    ['[ / ]','设定所选字幕的开始或结束'],['← / →','移动字幕块，Shift 加速 10 倍'],
    ['F5','试听当前一句'],['Ctrl+U / Ctrl+M','合并下一句'],['Delete','删除字幕块'],['Alt+Delete','只清空文字']
  ]],
  ['文字编辑与通用操作',[
    ['Enter / Esc','确认或放弃本次文字编辑'],['Shift+Enter','换行'],['Ctrl+Enter','在光标处分割'],
    ['Ctrl+空格','编辑时试听'],['Ctrl+F / F3','查找字幕'],['Ctrl+S','保存本机草稿'],
    ['Ctrl+E','导出 SRT'],['Ctrl+Z / Ctrl+Y','撤销或重做'],['?','显示或关闭快捷键说明']
  ]]
];
