export function sequence(start,end,gaps=[],marks=[]){
 const spans=[],cuts=[];
 let cursor=start;
 for(const [a,b] of [...gaps,[end,end]].sort((x,y)=>x[0]-y[0])){
  if(b<=cursor||a>end)continue;
  if(a>cursor)spans.push([cursor,a]);
  if(b>a){
   if(cuts.at(-1)?.b===cursor&&a<=cursor)cuts.at(-1).b=Math.min(end,b);
   else cuts.push({a:Math.max(cursor,a),b:Math.min(end,b)});
  }
  cursor=Math.min(end,b);
 }
 const pieces=spans.flatMap(([a,b])=>{
  const pts=[a,...marks.filter(t=>t>a&&t<b).sort((x,y)=>x-y),b];
  return pts.slice(1).map((t,i)=>[pts[i],t]);
 });
 return {cuts,spans,pieces};
}
export function trim(pieces,t,op){
 const part=pieces.find(([a,b])=>a<=t&&t<b)??(t===pieces.at(-1)?.[1]?pieces.at(-1):null);
 if(!part)return null;
 const [a,b]=part;
 if(op==='split')return t-a>=.04&&b-t>=.04?t:null;
 const gap=op==='q'?[a,t]:op==='w'?[t,b]:part;
 return gap[1]-gap[0]>=.04&&pieces.reduce((n,[x,y])=>n+y-x,0)-(gap[1]-gap[0])>=.04?gap:null;
}

export function pick(pieces,index,tool,previous=[],shift=false){
 const id=pieces[index]?.[0];
 if(id==null)return [];
 if(tool==='a')return pieces.slice(index).map(p=>p[0]);
 if(tool==='back')return pieces.slice(0,index+1).map(p=>p[0]);
 if(!shift)return [id];
 return previous.includes(id)?previous.filter(x=>x!==id):[...previous,id];
}
export function subtract(ranges,from,to){
 return ranges.flatMap(([a,b])=>b<=from||a>=to?[[a,b]]:[[a,from],[to,b]].filter(([l,r])=>r>l));
}
export function rippleEdge(edits,piece,side,delta,min,max){
 const [a,b]=piece,edge=piece[side];
 const next=edgeTarget(piece,side,delta,min,max);
 if(Math.abs(next-edge)<.001)return null;
 const left=Math.min(edge,next),right=Math.max(edge,next);
 const gaps=edits.gaps||[];
 return {...edits,gaps:(side===0?next>a:next<b)?[...gaps,[left,right]]:subtract(gaps,left,right)};
}

// Convert sentence omissions into editable source ranges before a trim.
export function sourceRanges(edits,omitted){
 const next={...edits,gaps:[...(edits.gaps||[])]};
 for(const {i,a,b} of omitted){
  next[i]=false;
  next.gaps.push([a,b]);
 }
 return next;
}
export function edgeTarget(piece,side,delta,min,max){
 const [a,b]=piece;
 if(b-a<.04)return piece[side];
 const t=side===0?Math.max(min,Math.min(b-.04,a+delta)):Math.min(max,Math.max(a+.04,b+delta));
 return Math.round(t*1000)/1000;
}
