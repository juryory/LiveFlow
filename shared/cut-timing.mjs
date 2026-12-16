function check(ok,message){if(!ok)throw Object.assign(new Error(message),{status:400});}
const frame=t=>Math.round(t*50);
const seconds=t=>frame(t)/50;

function captionLines(lines, breaks, wordIds) {
  const words=new Set(wordIds || []);
  if(words.size&&!Array.isArray(breaks))breaks=[];
  if (!Array.isArray(breaks) || (!breaks.length&&!words.size)) return lines.map(({from,to,text})=>[from/50,to/50,text]);
  const byLine = new Map();
  for (const pair of breaks) {
    if (!Array.isArray(pair) || pair.length!==2 || !Number.isInteger(pair[0])
      || !(Number.isInteger(pair[1]) || typeof pair[1]==='string')) continue;
    const [id,offset] = pair;
    if (!byLine.has(id)) byLine.set(id,new Set());
    byLine.get(id).add(offset);
  }
  const result = [];
  let pending = [];
  function flush() {
    if (!pending.length) return;
    const text = pending.map(part=>part.text).join('').trim();
    const from = pending[0].from, to = pending.at(-1).to;
    if (text && to-from>=15 && [...text].length<=24) result.push([from/50,to/50,text]);
    else for (const part of pending) if (part.text.trim()) result.push([part.from/50,part.to/50,part.text.trim()]);
    pending = [];
  }
  let previous;
  for (const line of lines) {
    if (previous && (line.id!==previous.id+1 || line.from-previous.to>25)) flush();
    const chars = [...line.text];
    const word=words.has(line.id);
    if(word&&pending.reduce((n,p)=>n+p.text.length,0)+chars.length>18)flush();
    const requested = word ? (byLine.has(line.id)?[chars.length]:[]) : [...(byLine.get(line.id)||[])].map(value=>{
      if (Number.isInteger(value)) return value;
      return line.text.startsWith(value)?[...value].length:0;
    }).filter(n=>n>0&&n<=chars.length).sort((a,b)=>a-b);
    const at = offset=>Math.round(line.from+(line.to-line.from)*offset/chars.length);
    const offsets = new Set();
    let previousEnd=line.from;
    for (const end of requested) {
      if (at(end)<=previousEnd || (end<chars.length && at(end)>=line.to)) continue;
      offsets.add(end);
      previousEnd=at(end);
    }
    let offset = 0;
    for (const end of new Set([...offsets,chars.length])) {
      pending.push({from:at(offset),to:at(end),text:chars.slice(offset,end).join('')});
      offset = end;
      if (offsets.has(end)) flush();
    }
    previous = line;
  }
  flush();
  return result;
}

// Older reviews used sentence IDs. Keep their original edits and whole-sentence
// cuts intact while exposing the recovered Tencent words for a second version.
function identity(doc,row,i,original){
  return doc.rough&&original!=null&&Object.hasOwn(row.identities||{},i)?row.identities[i]:original;
}
function reviewUnits(doc,row){
  const units=[];
  const omitted=new Set(row.omit||[]);
  doc.lines.forEach(([start,end,text,speaker],i)=>{
    if(end<=row.start||start>=row.end)return;
    speaker=identity(doc,row,i,speaker);
    const excluded=!!doc.turns&&speaker!==row.speaker;
    const group=row.captionMode==='words'&&doc.wordGroups?.[i];
    if(group){
      group.forEach(([a,b,t],j)=>{
        if(b>row.start&&a<row.end)units.push({id:i+'.'+j,start:a,end:b,text:t,parent:i,speaker,excluded,disabled:excluded||omitted.has(i)});
      });
    }else units.push({id:i,start,end,text,...(doc.turns?{speaker,excluded,disabled:excluded}:{})});
  });
  return units;
}

function compile(doc,row){
  const a=frame(row.start),b=frame(row.end);
  check(Number.isFinite(a)&&Number.isFinite(b)&&a>=0&&b<=frame(doc.duration)&&b>a,'原片起止时间超出范围');
  const omit=new Set(row.omit||[]), edits=row.edits||{};
  const units=reviewUnits(doc,row);
  const other=[];
  if(doc.turns){
    check(row.speaker&&units.some(u=>u.speaker===row.speaker),'请选取片段内的主讲人');
    for(const [i,[x,y,original]] of doc.turns.entries()){
      const id=identity(doc,row,i,original);
      if(frame(y)<=a||frame(x)>=b||id===row.speaker)continue;
      other.push([x,y]);
    }
    check(!units.some(u=>!u.excluded&&other.some(([x,y])=>frame(x)<frame(u.end)&&frame(y)>frame(u.start))),'检测到多人同时发言，请调整片段范围或跳过该选题');
  }
  const wordDrops=units.filter(u=>u.parent!=null&&omit.has(u.id)).map(u=>[u.start,u.end]);
  const drops=[...doc.cuts,...other,...wordDrops,...doc.lines.flatMap(([x,y],i)=>omit.has(i)?[[x,y]]:[])].map(pair=>pair.map(frame)).sort((x,y)=>x[0]-y[0]);
  let start=a,end=b;
  const spans=[];
  for(const [x,y] of drops){
    if(x>=end||y<=start||y<=x)continue;
    const last=spans.at(-1);
    if(x<=start){start=Math.max(start,y);continue;}
    if(last&&x<=last[1])last[1]=Math.max(last[1],y);
    else spans.push([x,y]);
  }
  if(spans.length&&spans.at(-1)[1]>=end)end=spans.pop()[0];
  const duration=(end-start-spans.reduce((s,[x,y])=>s+y-x,0))/50;
  const lines=[];
  units.forEach(({start:x,end:y,text:s,id:i,disabled})=>{
    const from=Math.max(start,frame(x)),to=Math.min(end,frame(y));
    if(disabled||omit.has(i)||to<=from)return;
    const t=String(edits[i]??s).replace(/[\r\n|{}\\]/g,'').trim();
    check(t.length>0&&t.length<=120,'每句字幕需为 1–120 字，删除片段请取消勾选');
    lines.push({id:i,from,to,text:t});
  });
  check(lines.length,'请至少保留一句对白');
  if(doc.turns){
    check(other.every(([x,y])=>frame(y)<=start||frame(x)>=end||spans.some(([l,r])=>l<=frame(x)&&r>=frame(y))),'剪辑仍包含其他说话人，请检查时间范围');
  }
  return {...(doc.turns?{speaker:row.speaker}:{}),start:start/50,end:end/50,duration,lines:row.captionMode==='words'?lines.map(l=>[l.from/50,l.to/50,l.text]):captionLines(lines,row.breaks,doc.wordIds),drop:spans.map(([x,y])=>[x/50,y/50])};
}
export {compile,seconds,reviewUnits};
