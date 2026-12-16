export function tc50(t){
 const f=Math.max(0,Math.round(t*50));
 return [Math.floor(f/180000),Math.floor(f/3000)%60,Math.floor(f/50)%60,f%50].map(v=>String(v).padStart(2,'0')).join(':');
}
export function byScore(a,b){
 const score=x=>x.score==null?-1:Number(x.score);
 const grade=x=>['S','A','B','C','D','E'].indexOf(x.grade)+1||9;
 return score(b)-score(a)||grade(a)-grade(b)||a.start-b.start;
}
