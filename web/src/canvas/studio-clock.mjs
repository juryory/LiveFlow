const ms=s=>Math.round(s*1000);
export function makeClock(start,end,lines,removed){
 const base=ms(start),last=ms(end),cuts=[];
 for(const line of lines.filter(removed)){
   const a=ms(line.a),b=ms(line.b),prev=cuts.at(-1);
   if(prev&&prev[1]>=a)prev[1]=Math.max(prev[1],b);
   else cuts.push([a,b]);
 }
 function project(t){
   return t-base-cuts.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(b,t)-a),0);
 }
 const duration=project(last);
 function source(t,tail=false){
   let p=Math.min(duration,Math.max(0,t))+base;
   for(const [a,b] of cuts)if(p>a||(!tail&&p===a))p+=b-a;
   return p;
 }
 const visible=cue=>({...cue,start:project(cue.start),end:project(cue.end)});
 const keep=cue=>cue.end>cue.start;
 return {base,duration,project,source,
   display:rows=>rows.map(visible).filter(keep),
   store:(next,old)=>[...old.filter(c=>!keep(visible(c))),...next.map(c=>({...c,start:source(c.start),end:source(c.end,true)}))].sort((a,b)=>a.start-b.start),
   words:groups=>lines.filter(l=>!removed(l)).flatMap(l=>(groups?.[l.i]||[]).map(([a,b,text])=>visible({start:ms(Math.max(a,l.a)),end:ms(Math.min(b,l.b)),text}))).filter(keep)
 };
}
