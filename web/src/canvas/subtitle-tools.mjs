import {clamp} from './subtitles.mjs';

const segmenter = new Intl.Segmenter(undefined,{granularity:'grapheme'});
export function linked(rows,i) {
  return Boolean(rows[i]?.linkBelow && rows[i].linkBelow===rows[i+1]?.linkAbove);
}
export function toggleLink(rows,i,token) {
  if (!rows[i+1]) throw new Error('请选择需要绑定的两句中的上一句');
  const next=rows.slice(), link=linked(rows,i) ? undefined : token;
  next[i]={...rows[i],linkBelow:link};
  next[i+1]={...rows[i+1],linkAbove:link};
  return next;
}
export function joinText(a,b) {
  return a+(/[a-z0-9]$/i.test(a) && /^[a-z0-9]/i.test(b)?' ':'')+b;
}

// Preview and commit share the exact same split, including multi-codepoint graphemes.
export function toolEdit(rows,i,tool,ratio,at,words=[]) {
  const cue=rows[i];
  const letters=Array.from(segmenter.segment(cue.text.trim()),item=>item.segment);
  if (letters.length<2 || cue.end-cue.start<2) throw new Error('这条字幕太短，无法切分');
  let cut=clamp(Math.round(letters.length*ratio),1,letters.length-1);
  let snapped;
  if(words.length>1 && ['c','1','2'].includes(tool)){
    const target=cue.start+ratio*(cue.end-cue.start);
    let cursor=0;
    const points=[];
    const text=cue.text.trim();
    for(const word of words){
      const index=text.indexOf(word.text,cursor);
      if(index<0||!/^[\p{P}\s]*$/u.test(text.slice(cursor,index))){cursor=-1;break;}
      if(cursor&&word.start>cue.start&&word.start<cue.end)points.push({index,time:word.start});
      cursor=index+word.text.length;
    }
    if(cursor>=0&&points.length&&/^[\p{P}\s]*$/u.test(text.slice(cursor))){
      snapped=points.reduce((a,b)=>Math.abs(a.time-target)<=Math.abs(b.time-target)?a:b);
      cut=Array.from(segmenter.segment(text.slice(0,snapped.index))).length;
    }
  }
  const left=letters.slice(0,cut).join('').trim(), right=letters.slice(cut).join('').trim();
  const next=rows.slice();
  const time=snapped?.time ?? (at>cue.start && at<cue.end ? at : clamp(Math.round(cue.start+ratio*(cue.end-cue.start)),cue.start+1,cue.end-1));
  if (tool==='c') {
    next.splice(i,1,{...cue,text:left,end:time,linkBelow:undefined},{...cue,text:right,start:time,linkAbove:undefined});
    return {rows:next,index:i+1,time,left,right,hint:'切割'};
  }
  const previous=tool==='1' || tool==='5';
  const other=previous ? i-1 : i+1;
  const neighbor=rows[other];
  if (!neighbor) throw new Error(previous?'没有上一句':'没有下一句');
  if (tool==='1' || tool==='2') {
    next[i]=previous ? {...cue,text:right,start:time} : {...cue,text:left,end:time};
    next[other]=previous ? {...neighbor,text:joinText(neighbor.text,left),end:time}
                         : {...neighbor,text:joinText(right,neighbor.text),start:time};
    return {rows:next,index:i,time,left,right,hint:previous?'前段并入上一句':'后段并入下一句'};
  }
  if (!linked(rows,Math.min(i,other))) throw new Error('请先选中两句中的上一句，按 B 绑定');
  next[i]={...cue,text:right};
  next[other]={...neighbor,text:previous?joinText(neighbor.text,left):joinText(left,neighbor.text)};
  return {rows:next,index:i,time:null,left,right,hint:previous?'前段移至上一句':'前段移至下一句'};
}

export function selectRange(rows,a,b) {
  const lo=Math.min(a,b), hi=Math.max(a,b);
  const first=rows.findIndex(cue=>cue.end>lo && cue.start<=hi);
  if (first<0) return null;
  const last=rows.findLastIndex(cue=>cue.start<hi && cue.end>lo);
  return [first,Math.max(first,last)];
}

export function mergeRange(rows,first,last) {
  const text=rows.slice(first,last+1).map(row=>row.text).reduce(joinText);
  return [...rows.slice(0,first),{...rows[first],text,end:rows[last].end,linkBelow:rows[last].linkBelow},...rows.slice(last+1)];
}

// A separate immutable reference track remains valid after text edits.
export function wordTrack(transcript){
  return (transcript?.segments||[]).flatMap(segment=>(segment.words||[]).map(w=>({
    start:Math.round(w.start*1000),end:Math.round(w.end*1000),text:w.text
  }))).filter(w=>w.text&&w.start>=0&&w.end>w.start).sort((a,b)=>a.start-b.start);
}
export function wordsBetween(words,start,end){
  let lo=0,hi=words.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(words[mid].start<start)lo=mid+1;else hi=mid;
  }
  const out=[];
  for(let i=Math.max(0,lo-1);i<words.length&&words[i].start<end;i++)if(words[i].end>start)out.push(words[i]);
  return out;
}
