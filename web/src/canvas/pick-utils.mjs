export function tc50(t){
 const f=Math.max(0,Math.round(t*50));
 return [Math.floor(f/180000),Math.floor(f/3000)%60,Math.floor(f/50)%60,f%50].map(v=>String(v).padStart(2,'0')).join(':');
}
export function markerList(rows,draft){
 const entries=rows.map((row,i)=>{
  const change=draft[row.k]||{};
  const title=change.title||row.title||row.topic||row.summary||'未命名观点';
  return [((i+1)+'. '+title),tc50(change.a??row.start)+' → '+tc50(change.b??row.end),
    row.reason,row.note].filter(Boolean).join('\n');
 });
 return ['智能打点 · 时:分:秒:帧（50 fps）',...entries].join('\n\n')+'\n';
}
export function byScore(a,b){
 const score=x=>x.score==null?-1:Number(x.score);
 const grade=x=>['S','A','B','C','D','E'].indexOf(x.grade)+1||9;
 return score(b)-score(a)||grade(a)-grade(b)||a.start-b.start;
}
