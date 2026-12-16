import {sequence,trim,pick,subtract,rippleEdge,edgeTarget,sourceRanges} from './sequence.mjs';
import React,{useEffect,useState,useRef,useMemo} from 'react';
import {MousePointer2,ChevronsRight,ChevronsLeft,ArrowLeftRight,ArrowLeft,Bookmark,Search,Play,Pause,SkipBack,SkipForward,Undo2,Redo2,Volume2,VolumeX,AudioLines,Film,Subtitles,Scissors,RotateCcw,Minus,Plus,Maximize2,ChevronDown,Check,PanelLeft,FileText,ListVideo,Download,ChevronRight,ScanLine} from 'lucide-react';
import {request,projectPath,assetContentUrl} from './api';

import {makeClock} from './studio-clock.mjs';
import {exportSrt,issue} from './subtitles.mjs';
import './studio.css';
const tools=[['v','选择','V',MousePointer2],['c','剃刀','C',Scissors],['b','波纹编辑','B',ArrowLeftRight],['a','向前轨道选择','A',ChevronsRight],['back','向后轨道选择','⇧A',ChevronsLeft]];
const EMPTY={past:[],value:null,future:[]};
const NO_EDITS={};

const fmt=t=>new Date(Math.max(0,t||0)*1000).toISOString().slice(11,19);
const short=t=>fmt(t).slice(3);
const colors=['#6bdbc1','#f4b789','#b6a3ff','#80baff','#f893b1','#cad67d'];
const hue=id=>colors[Number(id)%colors.length]||'#a1a7b5';
const tabs=['已入选','未入选','全部观点','收藏'];
const name=x=>x.title||x.topic||'未命名观点';
function Icon({title,children,...props}){return <button title={title} aria-label={title} {...props}>{children}</button>}

export default function Studio(){
 const id=new URLSearchParams(location.search).get('project');
 const [data,setData]=useState(),[error,setError]=useState('');
 useEffect(()=>{(async()=>{
  const project=await request(projectPath(id));
  const node=project.graph.nodes.find(n=>n.data.scriptKey==='cut_review');
  const asset=project.runtime[node?.id]?.outputs?.[0];
  if(!asset)throw Error('当前项目没有可预览的选题审核结果');
  const doc=JSON.parse((await request(projectPath(id)+'/assets/'+(asset.refinedFrom||asset.id)+'/text')).content);
  const audio=project.assets.find(a=>a.format==='mp3'&&a.sourceAssetIds?.includes(doc.sourceId));
  setData({id,doc,audio,src:assetContentUrl(id,doc.sourceId),project});
 })().catch(e=>setError(e.message));},[id]);
 return <div className="lf-studio">{data?<Editor {...data}/>:<div className="lfx-load">{error||'正在读取节目与选题…'}</div>}</div>;
}

function Editor({id,doc,audio,src,project}){
 const [tab,setTab]=useState(0),[q,search]=useState(''),[detail,inspect]=useState(false);
 const [stars,star]=useState([]),[key,select]=useState('0-0'),[original,compare]=useState(false);
 const [playing,playState]=useState(false),[mute,setMute]=useState(false),[rate,speed]=useState(1);
 const [now,time]=useState(0),[zoom,scale]=useState(1),[problem,fail]=useState('');
 const [mode,setMode]=useState(1);
 const [states,save]=useState({});
 const [left,foldLeft]=useState(false),[right,foldRight]=useState(false),[height,resize]=useState(null);
 const vstate=states[key]||EMPTY;
 const history=vstate,slot=key;
 const record=next=>save(old=>({...old,[slot]:next}));
 const push=value=>record({past:[...history.past.slice(-99),history.value],value,future:[]});
 const player=useRef(),transcript=useRef(),rail=useRef();
 const groups=useMemo(()=>[doc.rows,doc.rejected||[],doc.units||[]].map((list,k)=>list.map((r,i)=>({...r,key:k+'-'+i}))),[doc]);
 const all=groups.flat(),row=all.find(r=>r.key===key)||all[0];
 const sets=[...groups,all.filter(x=>stars.includes(x.key))];
 const visible=sets[tab].filter(x=>[name(x),x.summary,x.kind,x.rejected,x.grade,x.reason].join(' ').includes(q.trim()));
 const edits=vstate.value||NO_EDITS;
 const {start=row.start,end=row.end}=edits,len=end-start;
 const [busy,setBusy]=useState(false),[provider,setProvider]=useState('tencent');
 const lines=useMemo(()=>doc.lines.flatMap(([a,b,text,s],i)=>a<end&&b>start?[{a:Math.max(start,a),b:Math.min(end,b),text,s:s??doc.turns?.[i]?.[2],i}]:[]),[key,doc,start,end]);
 const omitted=l=>edits[l.i]??(row.removed?.includes(l.i)||row.omit?.includes(l.i)||false);
 const [tool,setTool]=useState('v'),[selected,setSelected]=useState([]);
 const gesture=useRef(null);
 useEffect(()=>{const track=rail.current?.querySelector('.lfx-track');if(track)clearEdge(track);},[tool,mode,original,key]);
 const holes=edits.holes||[];
 const black=!original&&holes.some(([a,b])=>now>=a&&now<b);
 const editable=mode===1&&!original;
 const seq=useMemo(()=>sequence(start,end,[...lines.filter(omitted).map(l=>[l.a,l.b]),...(edits.gaps||[])],edits.marks),[lines,edits]);
 const pieces=useMemo(()=>seq.pieces.flatMap(([a,b])=>sequence(a,b,holes).pieces),[seq]);
 useEffect(()=>setSelected([]),[seq,original,mode]);
 const ranges=useMemo(()=>sourceRanges(edits,lines.filter(omitted)),[lines,edits]);
 const kept=useMemo(()=>new Map(lines.map(l=>[l.i,pieces.reduce((n,[a,b])=>n+Math.max(0,Math.min(b,l.b)-Math.max(a,l.a)),0)])),[pieces,lines]);
 const removed=l=>kept.get(l.i)<.0005;
 const partial=l=>!removed(l)&&kept.get(l.i)<l.b-l.a-.0005;
 const clock=useMemo(()=>makeClock(start,end,seq.cuts,()=>true),[seq]);
 const duration=clock.duration/1000, ripple=!original&&duration>0;
 const trackLen=ripple?duration:len;
 const offset=t=>ripple?clock.project(Math.round(t*1000))/1000:t-start;
 const mapTime=useMemo(()=>ripple?t=>clock.source(Math.round(t*1000))/1000:t=>start+t,[ripple,clock,start]);
 const stamp=JSON.stringify([seq.spans,holes]);
 const fresh=edits.asr?.stamp===stamp;
 const raw=useMemo(()=>lines.map(l=>({start:Math.round(l.a*1000),end:Math.round(l.b*1000),text:row.edits?.[l.i]??l.text})).filter((cue,i,list)=>{const prev=list[i-1];return prev?.start!==cue.start||prev.end!==cue.end||prev.text!==cue.text}),[lines,row.edits]);
 const rows=useMemo(()=>fresh?edits.asr.rows:clock.display(raw.flatMap(c=>sequence(c.start,c.end,holes.map(([a,b])=>[Math.round(a*1000),Math.round(b*1000)])).spans.map(([start,end])=>({...c,start,end})))),[raw,clock,fresh,edits]);
 const position=Math.max(0,Math.min(clock.duration,clock.project(Math.round(now*1000))));
 const activeCue=rows.find(c=>c.start<=position&&c.end>position);
 const at=lines.find(l=>l.a<=now&&l.b>now);
 const pct=t=>offset(t)/trackLen*100+'%';
 const seek=t=>{const v=player.current;if(!v)return;
 if(!original){const gap=seq.cuts.find(g=>g.a<=t&&t<g.b);if(gap)t=gap.b;}v.currentTime=Math.min(end,Math.max(start,t));time(v.currentTime);};
 const drag=useRef(null);
 useEffect(()=>()=>{if(drag.current)cancelAnimationFrame(drag.current.frame);},[]);
 function scrubMove(e){
  const d=drag.current;
  if(!d||e.pointerId!==d.id)return;
  d.x=e.clientX;
  if(!d.frame)d.frame=requestAnimationFrame(ts=>{
   d.frame=0;
   if(drag.current!==d)return;
   const rect=d.track.getBoundingClientRect();
   const fraction=Math.max(0,Math.min(1,(d.x-rect.left)/rect.width));
   d.track.style.setProperty('--scrub',fraction*100+'%');
   const t=mapTime(trackLen*fraction);
   if(ts-d.last>=65){
    d.last=ts;
    time(t);
    const video=player.current;
    if(!video.seeking)video.currentTime=t;
   }
  });
 }
 function scrubStart(e){
  if(e.button!==0||!e.isPrimary||drag.current)return;
  e.preventDefault();
  const track=e.currentTarget;
  track.setPointerCapture(e.pointerId);
  drag.current={track,id:e.pointerId,last:-Infinity,frame:0,x:e.clientX,resume:!player.current.paused};
  player.current.pause();
  scrubMove(e);
 }
 function scrubEnd(e){
  const d=drag.current;
  if(!d||d.id!==e.pointerId)return;
  drag.current=null;
  cancelAnimationFrame(d.frame);
  const rect=d.track.getBoundingClientRect();
  const x=e.type==='pointerup'?e.clientX:d.x;
  const fraction=Math.max(0,Math.min(1,(x-rect.left)/rect.width));
  d.track.style.removeProperty('--scrub');
  seek(mapTime(trackLen*fraction));
  if(d.resume&&fraction<1&&e.type==='pointerup')player.current.play().catch(()=>{});
 }
 const toggle=()=>{const v=player.current;if(v.paused){if(v.currentTime>=end-.02||v.currentTime<start)seek(start);v.play().catch(()=>fail('播放失败，请检查浏览器视频解码支持'));}else v.pause();};
 const change=l=>{if(!l||mode!==1)return;
 const restore=removed(l);
 const next={...ranges,gaps:restore?subtract(ranges.gaps,l.a,l.b):[...ranges.gaps,[l.a,l.b]],holes:subtract(holes,l.a,l.b)};
 if(!sequence(start,end,[...next.holes,...next.gaps]).spans.length)return;
 player.current.pause();push(next);};
 const extend=before=>{
  player.current.pause();
  const a=before?Math.max(0,start-15):start,b=before?end:Math.min(doc.duration,end+15);
  push({...edits,start:a,end:b});
  player.current.currentTime=before?a:end;time(player.current.currentTime);
  transcript.current?.scrollTo(0,before?0:transcript.current.scrollHeight);
 };
 function removeSelection(close){
  if(!editable||!selected.length)return;
  const targets=pieces.filter(([a])=>selected.includes(a));
  if(!targets.length||targets.length===pieces.length)return;
  player.current.pause();
  push(close?{...edits,gaps:[...(edits.gaps||[]),...targets]}:{...edits,holes:[...holes,...targets]});
 }
 function point(e){
  const rect=e.currentTarget.getBoundingClientRect();
  return Math.max(0,Math.min(trackLen,(e.clientX-rect.left)*trackLen/rect.width));
 }
 function down(e){
  if(!editable||e.clientY-e.currentTarget.getBoundingClientRect().top<26)return scrubStart(e);
  if(e.button!==0||!e.isPrimary||drag.current||gesture.current)return;
  e.preventDefault();
  const track=e.currentTarget,t=point(e),src=mapTime(t);
  const i=pieces.findIndex(([a,b])=>offset(a)<=t&&t<offset(b));
  player.current.pause();
  if(tool==='c'){
   if(i>=0)cut('split',src);
   return;
  }
  if(i<0){


   setSelected([]);return;
  }
  if(tool==='b'){
   const [a,b]=pieces[i],side=t-offset(a)<offset(b)-t?0:1;
   const edge=pieces[i][side];
   const barriers=holes;
   const min=Math.max(start,pieces[i-1]?.[1]??start,...barriers.map(p=>p[1]).filter(x=>x<=a));
   const max=Math.min(end,pieces[i+1]?.[0]??end,...barriers.map(p=>p[0]).filter(x=>x>=b));
   gesture.current={id:e.pointerId,t,i,side,min,max,edge,x:e.clientX,width:track.getBoundingClientRect().width};
   track.setPointerCapture(e.pointerId);
   setSelected([a]);move(e);return;
  }
  setSelected(pick(pieces,i,tool,selected,e.shiftKey));
  if(tool==='v'&&!e.shiftKey){
   gesture.current={id:e.pointerId,t,i,select:true};track.setPointerCapture(e.pointerId);
  }
 }
 function move(e){
  if(drag.current)return scrubMove(e);
  const g=gesture.current,track=e.currentTarget,t=point(e);
  if(g&&g.id!==e.pointerId)return;
  if(g?.select){
   const lo=Math.min(t,g.t),hi=Math.max(t,g.t);
   setSelected(pieces.filter(([a,b])=>offset(b)>lo&&offset(a)<=hi).map(p=>p[0]));return;
  }
  if(editable&&tool==='b'){
   const i=g?.i??(e.clientY-track.getBoundingClientRect().top>=26?pieces.findIndex(([a,b])=>offset(a)<=t&&t<offset(b)):-1);
   if(i<0){clearEdge(track);return;}
   const [a,b]=pieces[i],side=g?.side??(t-offset(a)<offset(b)-t?0:1);
   const edge=pieces[i][side];
   const delta=g?(e.clientX-g.x)*trackLen/g.width:0;
   const target=g?edgeTarget(pieces[i],side,delta,g.min,g.max):edge;
   if(g)g.next=rippleEdge(ranges,pieces[i],side,delta,g.min,g.max);
   const distance=target-edge;
   track.dataset.edge=side?'tail':'head';
   const x=(offset(edge)+distance)/trackLen*100;
   track.style.setProperty('--guide',x+'%');
   const tip=track.querySelector('.seq-edge-label');
   const amount=side?distance:-distance;
   tip.textContent=(side?'片尾':'片头')+' '+fmt(target)+'.'+String(Math.round(target*1000)%1000).padStart(3,'0')+(g?'  '+(amount>=0?'+':'')+amount.toFixed(3)+'s':'');
   tip.style.transform=x>55?'translateX(-100%)':'none';
  }else if(editable&&tool==='c'&&e.clientY-track.getBoundingClientRect().top>=26)track.style.setProperty('--guide',t/trackLen*100+'%');
  else track.style.removeProperty('--guide');
 }
 function clearEdge(track){
  delete track.dataset.edge;
  track.style.removeProperty('--guide');
 }
 function up(e){
  const g=gesture.current;
  if(!g)return scrubEnd(e);
  if(g.id!==e.pointerId)return;
  if(e.type==='pointerup')move(e);
  gesture.current=null;clearEdge(e.currentTarget);
  if(e.type==='pointerup'&&g.next)push(g.next);
 }
 const cut=(op,source)=>{
  if(mode!==1||original)return;
  player.current.pause();
  const t=source??Math.round(player.current.currentTime*1000)/1000;
  const result=trim(pieces,t,op);
  if(result==null)return;
  if(op==='split')push({...edits,marks:[...(edits.marks||[]),result]});
  else {push({...edits,gaps:[...(edits.gaps||[]),result]});seek(result[1]);}
 };
 useEffect(()=>{
  const gap=seq.cuts.find(g=>now>=g.a&&now<g.b);
  if(!original&&now>=seq.spans.at(-1)?.[1])seek(Math.max(seq.spans.at(-1)[0],seq.spans.at(-1)[1]-.05));
  else if(now<start||now>end||(!original&&gap))seek(!original&&gap?gap.b:Math.max(start,Math.min(end,now)));
 },[seq,original]);
 async function recognize(){
  if(provider==='tencent'&&!confirm('仅上传当前剪后序列的音频到腾讯云 COS 并调用语音识别，可能计费。继续吗？'))return;
  player.current.pause();setBusy(true);
  try{
   const {segments}=await request(projectPath(id)+'/assets/'+doc.sourceId+'/sequence-asr',{method:'POST',body:JSON.stringify({spans:seq.spans,provider})});
   const cues=segments.map(x=>({start:Math.round(x.start*1000),end:Math.min(clock.duration,Math.round(x.end*1000)),text:x.text})).filter(x=>x.end>x.start);
   if(!cues.length)throw Error('没有识别到字幕');
   save(old=>{
    const h=old[key]||EMPTY;
    if(h.value!==vstate.value){alert('序列已修改，未覆盖当前字幕，请重新识别');return old;}
    return {...old,[key]:{past:[...h.past,h.value],future:[],value:{...edits,asr:{stamp,rows:cues}}}};
   });
  }catch(err){alert(err.message)}finally{setBusy(false)}
 }
 const undo=()=>history.past.length&&record({past:history.past.slice(0,-1),value:history.past.at(-1),future:[history.value,...history.future]});
 const redo=()=>history.future.length&&record({past:[...history.past,history.value],value:history.future[0],future:history.future.slice(1)});
 const choose=k=>{player.current.pause();select(k);scale(1);inspect(mode===0);};
 const switchTab=i=>{setTab(i);search('');if(sets[i].length)choose(sets[i][0].key);};
 useEffect(()=>{seek(start);transcript.current?.scrollTo(0,0);if(rail.current)rail.current.scrollLeft=0;},[key]);
 useEffect(()=>{if(playing)transcript.current?.querySelector('.lfx-current')?.scrollIntoView({block:'nearest'});},[at?.i,playing]);
 useEffect(()=>{const el=rail.current;if(!el||zoom===1||drag.current)return;const x=offset(now)/trackLen*el.scrollWidth;if(x<el.scrollLeft||x>el.scrollLeft+el.clientWidth)el.scrollLeft=x-el.clientWidth/2;},[now,zoom]);
 useEffect(()=>{const k=e=>{if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;
 if(e.code==='Space'){e.preventDefault();toggle();}
 if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();seek(mapTime(Math.max(0,Math.min(trackLen,offset(now)+(e.key==='ArrowRight'?1:-1)))));}
 if(mode!==1)return;
 if(editable&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!gesture.current&&!drag.current){
  const next={KeyV:'v',KeyC:'c',KeyB:'b',KeyA:e.shiftKey?'back':'a'}[e.code];
  if(next){e.preventDefault();setTool(next);}
  if(e.code==='Escape'){setTool('v');setSelected([]);}
  if(e.code==='Delete'){e.preventDefault();removeSelection(e.shiftKey);}
  if(['KeyQ','KeyW'].includes(e.code)){e.preventDefault();cut(e.code==='KeyQ'?'q':'w');}
 }
 if(e.ctrlKey&&['z','y'].includes(e.key)){e.preventDefault();e.key==='z'?undo():redo();}
 };window.addEventListener('keydown',k);return()=>window.removeEventListener('keydown',k);});
 useEffect(()=>{
  const v=player.current;
  v.muted=mute||black;v.style.opacity=black?'0':'1';
  if(!playing)return;
  let id,hidden=black;
  function frame(){const v=player.current;if(!v||v.paused)return;
   if(!original&&holes.length){
    const blank=holes.some(([a,b])=>v.currentTime>=a&&v.currentTime<b);
    if(blank!==hidden){hidden=blank;v.muted=mute||blank;v.style.opacity=blank?'0':'1';time(v.currentTime);}
   }
   if(v.currentTime>=end||(!original&&seq.cuts.some(g=>v.currentTime>=g.a&&v.currentTime<g.b)))tick(v);
   id=requestAnimationFrame(frame);}
  id=requestAnimationFrame(frame);return()=>cancelAnimationFrame(id);
 },[playing,seq,original,mute,black]);
 function tick(v){
   if(drag.current)return;
   if(v.currentTime>=end){v.pause();time(end);return;}
   const skip=!original&&!v.paused&&seq.cuts.find(l=>l.a<=v.currentTime&&l.b>v.currentTime);
   if(skip)v.currentTime=skip.b;
   time(v.currentTime);
 }
 const switchMode=i=>{
  player.current.pause();setMode(i);inspect(i===0);compare(i===3);foldRight(false);
 };
 const srt=()=>{
  const invalid=rows.findIndex((r,i)=>!r.text.trim()||issue(rows,i));
  if(invalid>=0){window.alert('请检查第 '+(invalid+1)+' 条字幕的文字与时间');return;}
  const url=URL.createObjectURL(new Blob([exportSrt(rows)],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download=name(row)+'.srt';a.click();setTimeout(()=>URL.revokeObjectURL(url),500);
 };
 const download=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify({source:doc.sourceName,title:name(row),start,end,sequence:pieces,blankRanges:holes,subtitles:rows,lines:lines.map(l=>({...l,keep:!removed(l),keptSeconds:kept.get(l.i)}))},null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=name(row)+'-试剪.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),500);
 };
 return <div className={'lfx-editor '+(left?'fold-left ':'')+(right?'fold-right ':'')} style={{'--track-size':height?height+'px':undefined}}>
 <header className="lfx-bar">
  <a href={'?project='+id} title="返回画布"><ArrowLeft size={17}/></a><span className="lfx-logo"><AudioLines size={19}/></span><b>LiveFlow</b><i/><span>剪辑工作台</span><ChevronRight size={14}/><span className="lfx-project">{project.name.split('（')[0]}</span>
  <div className="lfx-modes">{['选题','选片','粗剪'].map((t,i)=><button key={t} aria-pressed={i===0?mode===0:i===1?mode===3:mode===1} onClick={()=>switchMode([0,3,1][i])}>{t}</button>)}</div>
  <span className="lfx-space"/><em>预览 · 未写入项目</em>
  <Icon title="折叠选题库" onClick={()=>foldLeft(!left)}><PanelLeft/></Icon>
  <Icon title="折叠右栏" onClick={()=>foldRight(!right)}><PanelLeft style={{transform:'rotate(180deg)'}}/></Icon>
  <button className="lfx-primary" onClick={download}><Download size={15}/>下载试剪方案</button>
 </header>
 <aside className="lfx-left">
  <div className="lfx-heading"><ListVideo size={18}/>选题库<span className="lfx-space"/><small>{fmt(doc.duration)}</small></div>
  <div className="lfx-filter">{tabs.map((t,i)=><button key={t} className={tab===i?'on':''} onClick={()=>switchTab(i)}>{t}<span>{sets[i].length}</span></button>)}</div>
  <label className="lfx-search"><Search size={15}/><input value={q} onChange={e=>search(e.target.value)} placeholder="搜索选题、类型或理由"/></label>
  <div className="lfx-list">{visible.map(x=><article key={x.key} className={key===x.key?'on':''}>
    <button className="lfx-item" onClick={()=>choose(x.key)}>
      <div><span className="lfx-grade" style={{color:hue('SABCDE'.indexOf(x.grade))}}>{x.grade||'—'}</span><small>{x.kind||x.expiry||'节目观点'}</small>{x.score!=null&&<b>{x.score} 分</b>}</div>
      <strong>{name(x)}</strong><div><small>{fmt(x.start)} – {fmt(x.end)}</small><span>{short(x.end-x.start)}</span></div>
    </button>
    <Icon title={stars.includes(x.key)?'取消收藏':'收藏选题'} onClick={()=>star(stars.includes(x.key)?stars.filter(k=>k!==x.key):[...stars,x.key])}><Bookmark size={15} fill={stars.includes(x.key)?'#69dfc4':'none'}/></Icon>
  </article>)}{!visible.length&&<p>{tab===3?'点击选题旁的书签收藏':'没有匹配选题'}</p>}</div>
 </aside>
 <section className="lfx-monitor">
   <div className="lfx-heading"><ScanLine size={16}/><span>监看</span><span className="lfx-space"/>{<div className="lfx-switch">{['原片','剪后'].map((x,i)=><button key={x} className={original===(i===0)?'on':''} onClick={()=>compare(i===0)}>{x}</button>)}</div>}</div>
   <div className="lfx-stage"><div className="lfx-frame">
     <video ref={player} src={src} muted={mute||black} style={{opacity:black?0:1}} playsInline preload="auto" onClick={toggle} onLoadedMetadata={()=>seek(start)} onTimeUpdate={e=>tick(e.target)} onPlay={()=>playState(true)} onPause={()=>playState(false)} onError={()=>fail('原片无法加载')}/>
     {!original&&!black&&activeCue&&<span>{activeCue.text}</span>}
   </div>{problem&&<small>{problem}</small>}</div>
   <div className="lfx-controls"><div><Icon title="静音" onClick={()=>setMute(!mute)}>{mute?<VolumeX/>:<Volume2/>}</Icon><select aria-label="播放速度" value={rate} onChange={e=>{speed(+e.target.value);player.current.playbackRate=+e.target.value;}}>{[.5,1,1.25,1.5,2].map(x=><option key={x} value={x}>{x}×</option>)}</select></div>
   <div><Icon title="上一句" onClick={()=>seek(lines.filter(l=>l.a<now-.1).at(-1)?.a??start)}><SkipBack/></Icon><Icon title="播放或暂停 Space" className="lfx-play" onClick={toggle}>{playing?<Pause fill="currentColor"/>:<Play fill="currentColor"/>}</Icon><Icon title="下一句" onClick={()=>seek(lines.find(l=>l.a>now+.05)?.a??end)}><SkipForward/></Icon></div>
   <div><small>{short(ripple?position/1000:now-start)} / {short(trackLen)}</small><Icon title="全屏原片" onClick={()=>player.current.requestFullscreen()}><Maximize2/></Icon></div></div>
 </section>
 <div className="lfx-grip" title="拖动调整时间轴高度" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(Math.max(215,Math.min(innerHeight-360,innerHeight-e.clientY)));}} onDoubleClick={()=>resize(null)}/>
 <section className="lfx-right">
  <div className="lfx-heading"><button className={!detail?'active':''} onClick={()=>switchMode(1)}>粗剪</button><button className={detail?'active':''} onClick={()=>switchMode(0)}>选题分析</button><span className="lfx-space"/><FileText size={16}/></div>
  <div className="lfx-intro"><strong>{name(row)}</strong><small>{row.grade} 级　·　{row.kind||'节目观点'}　·　{lines.length} 句　·　{pieces.length} 段{fresh?" · 字幕已更新":edits.asr?" · 请重新识别":""}</small></div>
  <div className="lfx-text" ref={transcript}>
   {detail?<div className="lfx-info">{[['未入选原因',row.rejected],['观点摘要',row.summary],['选题依据',row.reason],['剪后复核',row.note],['原片范围',fmt(start)+' – '+fmt(end)],['疑似说话人误标',row.suspect?.length?row.suspect.join('、'):'无标记']].map(([t,v])=>v?<div key={t}><small>{t}</small><p>{v}</p></div>:null)}</div>:
    lines.map(l=><div key={l.i} className={'lfx-line '+(removed(l)?'omit ':'')+(at===l?'lfx-current':'')}>
     <button onClick={()=>seek(l.a)}><small><i style={{background:hue(l.s)}}/>说话人 {l.s??'?'}{partial(l)&&<span className="seq-partial">保留 {kept.get(l.i).toFixed(2)}s</span>}<time>{fmt(l.a)}</time></small><span>{l.text}</span></button>
     <Icon title={removed(l)?'恢复此句':'剪掉此句'} disabled={mode!==1} onClick={()=>change(l)}>{removed(l)?<RotateCcw/>:<Scissors/>}</Icon></div>)}
  </div>
 </section>
 <section className="lfx-bottom">
  <div className="lfx-tools seq-tools"><b>{fmt(now)}<small>.{(now%1).toFixed(2).slice(2)}</small></b>
   <Icon title="撤销 Ctrl+Z" disabled={!history.past.length} onClick={undo}><Undo2/></Icon><Icon title="重做 Ctrl+Y" disabled={!history.future.length} onClick={redo}><Redo2/></Icon><i/>
   <button disabled={start<=0} onClick={()=>extend(true)}>← 前补 15s</button>
   <button disabled={end>=doc.duration} onClick={()=>extend(false)}>后补 15s →</button>
   {mode===1&&!original?<><strong className="seq-active">{tools.find(t=>t[0]===tool)[1]} · {selected.length} 段</strong>
   <button title="从上一切点删到播放头" onClick={()=>cut('q')}>向前删 Q</button>
   <button title="从播放头删到下一切点" onClick={()=>cut('w')}>向后删 W</button>
   <button disabled={!selected.length||selected.length===pieces.length} title="删除选区，保留空白" onClick={()=>removeSelection(false)}>删除 Del</button>
   <button disabled={!selected.length||selected.length===pieces.length} title="波纹删除并合拢" onClick={()=>removeSelection(true)}>波纹删 ⇧Del</button>
   {holes.length>0&&<button onClick={()=>push({...edits,gaps:[...(edits.gaps||[]),...holes],holes:[]})}>合拢空白</button>}
   <select value={provider} aria-label="识别引擎" onChange={e=>setProvider(e.target.value)}><option value="tencent">腾讯云</option><option value="local">本地</option></select>
   <button title={holes.length?"请先合拢空白后识别":""} disabled={busy||!duration||!!holes.length} onClick={recognize}>{busy?'识别中…':fresh?'已更新 · 再识别':'重新识别字幕'}</button>
   <button onClick={srt} disabled={!rows.length}>导出 SRT</button></>:<button onClick={()=>switchMode(1)}>进入粗剪 →</button>}
   <span className="lfx-space"/><small>原片 {len.toFixed(1)}s　/　剪后 <b>{duration.toFixed(1)}s</b></small><i/>
   <Icon title="缩小" onClick={()=>scale(Math.max(1,zoom-1))}><Minus/></Icon><input aria-label="时间轴缩放" type="range" min="1" max="32" value={zoom} onChange={e=>scale(+e.target.value)}/><Icon title="放大" onClick={()=>scale(Math.min(32,zoom+1))}><Plus/></Icon>
  </div>
  <div className={'lfx-tracks '+(editable?'has-tools':'')}>
  {editable&&<div className="seq-palette" role="toolbar" aria-label="粗剪工具">{tools.map(([id,label,key,Icon])=><button key={id} aria-label={label} title={label+' ('+key+')'} aria-pressed={tool===id} onClick={()=>setTool(id)}><Icon size={15}/><span>{key}</span></button>)}</div>}<div className="lfx-names"><span/><span><Film/>视频</span><span><AudioLines/>音频</span><span><Subtitles/>字幕</span></div>
  <div className="lfx-rail" ref={rail}><div className="lfx-track" style={{width:zoom*100+'%'}} data-tool={editable?tool:'scrub'} onDoubleClick={e=>{
   if(!editable||tool!=='v'||e.clientY-e.currentTarget.getBoundingClientRect().top<26)return;
   const src=mapTime(point(e)),hole=holes.find(([a,b])=>src>=a&&src<b);
   if(hole)push({...edits,holes:holes.filter(h=>h!==hole),gaps:[...(edits.gaps||[]),hole]});
  }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onPointerLeave={e=>{if(!gesture.current)clearEdge(e.currentTarget)}}>
    <div className="lfx-ruler">{Array.from({length:10*zoom},(_,i)=><span key={i}>{short(trackLen*i/(10*zoom))}</span>)}</div>
    <Filmstrip src={src} mapTime={mapTime} len={trackLen}/>
    <Wave id={id} audio={audio} start={start} end={end} duration={doc.duration} mapTime={mapTime} trackLen={trackLen}/>
    <div className="lfx-cues">{(ripple?rows:raw.map(c=>({...c,start:c.start-start*1000,end:c.end-start*1000}))).map((l,i)=><div key={i} style={{left:l.start/trackLen/10+'%',width:(l.end-l.start)/trackLen/10+'%',background:'#62d9c036',color:'#83edd7'}}>{l.text}</div>)}</div>
    {original&&seq.cuts.map(l=><div key={l.a} className="lfx-cut" style={{left:pct(l.a),width:(l.b-l.a)/len*100+'%'}}/>)}
    {!original&&holes.map(([a,b])=><div key={'gap'+a} className="seq-blank" style={{left:pct(a),width:(offset(b)-offset(a))/trackLen*100+'%'}}/>)}
    {pieces.map(([a,b])=><div className={'seq-piece '+(selected.includes(a)?'chosen':'')} key={a} style={{left:pct(a),width:(offset(b)-offset(a))/trackLen*100+'%'}}/>)}
    {[row.start,row.end].map(t=><div key={t} className="seq-ai" title="AI 初始打点" style={{left:pct(t)}}/>)}
    <div className="seq-edge-label"/>
    <div className="lfx-head" style={{left:"var(--scrub, "+pct(Math.max(start,now))+")"}}/>
  </div></div></div>
 </section>
 </div>;
}

function Filmstrip({src,mapTime,len}){
 const ref=useRef();
 useEffect(()=>{
  const canvas=ref.current,ctx=canvas.getContext('2d'),v=document.createElement('video');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  v.muted=true;v.preload='metadata';let i=0;
  v.onloadedmetadata=()=>{v.currentTime=mapTime(len/32);};
  v.onseeked=()=>{
   const w=v.videoWidth,h=v.videoHeight;
   if(!w)return;
   const size=Math.min(w,h);
   for(let j=0;j<2;j++)ctx.drawImage(v,(w-size)/2,(h-size)*.33,size,size,(i*2+j)*80,0,80,80);
   if(++i<16)v.currentTime=mapTime(len*(i+.5)/16);
  };
  v.src=src;
  return()=>{v.onloadedmetadata=v.onseeked=null;v.removeAttribute('src');v.load();};
 },[src,mapTime,len]);
 return <canvas className="lfx-film" width="2560" height="80" ref={ref}/>;
}
function Wave({id,audio,start,end,duration,mapTime,trackLen}){
 const canvas=useRef();
 useEffect(()=>{
  const el=canvas.current,ctx=el.getContext('2d'),abort=new AbortController();
  ctx.clearRect(0,0,el.width,el.height);
  if(!audio)return;
  const ac=new AudioContext();
  (async()=>{
   const from=Math.floor(start/duration*audio.size),to=Math.min(audio.size-1,Math.ceil(end/duration*audio.size));
   const res=await fetch(assetContentUrl(id,audio.id),{headers:{Range:'bytes='+from+'-'+to},signal:abort.signal});
   if(res.status!==206){await res.body?.cancel();return;}
   const pcm=(await ac.decodeAudioData(await res.arrayBuffer())).getChannelData(0);
   if(abort.signal.aborted)return;
   const step=pcm.length/1200*trackLen/(end-start);
   ctx.fillStyle='#62d9c0';
   for(let i=0;i<1200;i++){
    let peak=0;
    const index=Math.max(0,Math.floor((mapTime(i/1200*trackLen)-start)/(end-start)*pcm.length));for(let j=index;j<Math.min(pcm.length,index+step);j++)peak=Math.max(peak,Math.abs(pcm[j]));
    const h=Math.min(39,1+Math.sqrt(peak)*45);
    ctx.fillRect(i*2,40-h,1.5,h*2);
   }
  })().catch(()=>{}).finally(()=>ac.close());
  return()=>abort.abort();
 },[id,audio,start,end,duration,mapTime,trackLen]);
 return <canvas className="lfx-wave" width="2400" height="80" ref={canvas}/>;
}
