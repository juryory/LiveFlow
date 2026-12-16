import React,{useState,useMemo,useRef,useEffect} from 'react';
import {Undo2,Redo2,Merge,Trash2,BoxSelect,Scissors,MousePointer2,Link2,Minus,Plus} from 'lucide-react';
import {assetContentUrl} from './api';
import SubtitleTimeline from './SubtitleTimeline';
import {toolEdit,wordsBetween,mergeRange,toggleLink,linked} from './subtitle-tools.mjs';
import {timingEdit} from './subtitle-keys.mjs';
import {stamp,measureCue,clamp} from './subtitles.mjs';
import './subtitle-studio.css';

function usePeaks({id,audio,start,end,doc,clock}){
 const [data,setData]=useState(null);
 useEffect(()=>{
  setData(null);
  if(!audio||!clock.duration)return;
  const controller=new AbortController();
  (async()=>{
    const size=audio.size,from=Math.floor(start/doc.duration*size),to=Math.min(size-1,Math.ceil(end/doc.duration*size));
    const res=await fetch(assetContentUrl(id,audio.id),{headers:{Range:'bytes='+from+'-'+to},signal:controller.signal});
    if(res.status!==206){await res.body?.cancel();return;}
    const ctx=new OfflineAudioContext(1,1,8000);
    const buf=(await ctx.decodeAudioData(await res.arrayBuffer())).getChannelData(0);
    if(controller.signal.aborted)return;
    const peaks=new Float32Array(Math.ceil(clock.duration/5));
    for(let i=0;i<peaks.length;i++){
      const a=Math.round((clock.source(i*5)-clock.base)*8);
      let max=0;
      for(let j=a;j<a+40;j++)max=Math.max(max,Math.abs(buf[j]||0));
      peaks[i]=Math.sqrt(max);
    }
    setData(peaks);
  })().catch(()=>{});
  return ()=>controller.abort();
 },[audio,clock]);
 return data;
}
export function highlight(text,m){
 return <>{text.slice(0,m.end)}{m.end<text.length&&<mark className="st-excess">{text.slice(m.end)}</mark>}</>;
}
export default function CaptionPanel(props){
 const {clock,rows,position,playing,seek,player,commit,undo,redo,history,words,limit,setLimit,collapse}=props;
 const [index,pick]=useState(Math.max(0,rows.findIndex(c=>c.end>position)));
 const [tool,setTool]=useState(''),[range,select]=useState(null),[hover,setHover]=useState(null),[message,notify]=useState('');
 const [zoom,setZoom]=useState(85),[token,move]=useState(0),[show,display]=useState(true);
 const track=useRef(),list=useRef();
 const peaks=usePeaks(props);
 const selected=Math.min(index,rows.length-1),current=rows[selected],box=tool==='box',cut=!!tool&&!box;
 const metrics=useMemo(()=>rows.map(c=>measureCue(c.text,limit)),[rows,limit]);
 const over=metrics.flatMap((m,i)=>m.count>limit?[i]:[]);
 const active=rows.findIndex(c=>c.start<=position&&c.end>position);
 function focus(){track.current?.focus({preventScroll:true});}
 function jump(t){player.current.pause();seek(t);move(n=>n+1);}
 function go(i){if(rows[i]){pick(i);select(null);jump(rows[i].start);focus();}}
 function choose(t){setTool(t===tool?'':t);setHover(null);notify('');focus();}
 function edit(next,i){commit(next);pick(Math.max(0,Math.min(next.length-1,i)));select(null);notify('');setHover(null);}
 function patch(i,c){edit(rows.map((x,j)=>j===i?c:x),i);}
 function split(i,ratio){
  const c=rows[i];
  return toolEdit(rows,i,tool,ratio,Math.round(c.start+ratio*(c.end-c.start)),wordsBetween(words,c.start,c.end));
 }
 let hint=null;
 if(cut&&hover&&rows[hover.index])try{hint=split(hover.index,hover.ratio);}catch(e){hint={error:e.message};}
 function action(k){
   try{
    const a=range?.[0]??selected,b=range?.[1]??selected;
    if(k==='undo'||k==='redo'){select(null);setHover(null);return k==='undo'?undo():redo();}
    if(k==='v'||k==='escape'){select(null);return choose('');}
    if(['c','1','2','5','6','r'].includes(k))return choose(k==='r'?'box':k);
    if(!current)return;
    player.current.pause();
    if(k==='delete')edit(rows.filter((_,j)=>j<a||j>b),a);
    if(k==='m'){
     if(!rows[a+1])throw Error('没有下一句可合并');
     edit(mergeRange(rows,a,Math.max(a+1,b)),a);
    }
    if(k==='b')edit(toggleLink(rows,selected,crypto.randomUUID()),selected);
    if(k==='3'||k==='4'){const r=timingEdit(rows,k,position,selected,clock.duration);edit(r.rows,r.index);}
    focus();
   }catch(e){notify(e.message);}
 }
 useEffect(()=>{
  function key(e){
    if(e.isComposing||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName))return;
    const k=e.key.toLowerCase();
    if(e.ctrlKey||e.metaKey){if(k==='z'||k==='y'){e.preventDefault();action(k==='y'||e.shiftKey?'redo':'undo');}return;}
    if(['c','v','r','b','m','delete','escape','1','2','3','4','5','6'].includes(k)){e.preventDefault();action(k);}
  }
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
 });
 useEffect(()=>{if(playing&&active>=0)pick(active);},[playing,active]);
 useEffect(()=>{list.current?.children[selected]?.scrollIntoView({block:'nearest'});},[selected]);
 const button=(k,icon,label,disabled=false,pressed=false)=><button key={k} disabled={disabled} title={label} aria-pressed={pressed} onClick={()=>action(k)}>{icon}{label}</button>;
 return <>
 <section className="lfx-right cap-right">
  <div className="lfx-heading">{collapse}字幕精修 <small>{rows.length} 条</small><span className="lfx-space"/><small>字数上限</small><input aria-label="字数上限" type="number" min="1" max="200" value={limit} onChange={e=>setLimit(clamp(Math.floor(+e.target.value),1,200))}/></div>
  <div className="cap-meta"><small>成片时间 · 仅修改字幕</small><button disabled={!over.length} onClick={()=>go(over.find(i=>i>selected)??over[0])}>超长 {over.length} 条 ↓</button></div>
  <div className="lfx-text" ref={list}>{rows.map((c,i)=><button key={i} className={'cap-line '+(i===selected||range&&i>=range[0]&&i<=range[1]?'lfx-current':'')} onClick={()=>go(i)}>
    <small>{String(i+1).padStart(2,'0')}　{stamp(c.start).slice(3)} – {stamp(c.end).slice(3)} {linked(rows,i)&&' · 已绑定'}</small>
    <span>{highlight(c.text,metrics[i])}</span>
  </button>)}</div>
  {current&&<div className="cap-edit"><div className="cap-meta">第 {selected+1} 条 <small>{metrics[selected].count} / {limit} 字</small></div>
    <textarea aria-label="编辑当前字幕" value={current.text} onFocus={()=>player.current.pause()} onChange={e=>patch(selected,{...current,text:e.target.value})} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();go(selected+1);}}}/>
  </div>}
 </section>
 <section className="lfx-bottom cap-bottom">
  <div className="lfx-tools">
   <b>{stamp(position).slice(3)}</b>
   {button('undo',<Undo2/>,'撤销',!history.past.length)}
   {button('redo',<Redo2/>,'重做',!history.future.length)}
   {button('v',<MousePointer2/>,'选择',false,!tool)}
   {button('c',<Scissors/>,'分割 C',false,tool==='c')}
   {button('r',<BoxSelect/>,'框选 R',false,box)}
   {button('m',<Merge/>,'合并 M',!current)}
   {button('b',<Link2/>,'绑定 B',!current,linked(rows,selected))}
   {button('delete',<Trash2/>,'删字幕',!current)}
   <button aria-pressed={show} onClick={()=>display(!show)}>逐词</button>
   <span className="lfx-space"/><button title="缩小" onClick={()=>setZoom(Math.max(10,zoom-20))}><Minus/></button>{zoom}px/s<button title="放大" onClick={()=>setZoom(Math.min(600,zoom+20))}><Plus/></button>
  </div>
  <div className="cap-tip">{message||hint?.error||(hint?hint.hint+'　'+hint.left+' ︱ '+hint.right:cut?'分割工具 '+tool.toUpperCase()+' · 移至字幕块预览，点击执行':box?'拖动框选字幕，按 M 合并':'双击字幕条编辑文字　·　1 / 2 分割并入前后句　·　3 / 4 设置起止　·　5 / 6 移动已绑定文字　·　滚轮缩放')}</div>
  <SubtitleTimeline textLimit={limit} onEdit={go} src={props.mediaUrl} audioDuration={clock.duration} track={track} words={show?words:[]} peaks={peaks} metrics={metrics} highlighted={highlight} box={box} range={range}
   onBox={r=>{select(r);if(r)pick(r[0]);setTool('');}} blockMode focusTrack={focus} cut={cut}
   onCut={(i,r)=>{try{const x=split(i,r);edit(x.rows,x.index);if(x.time!=null)jump(x.time);}catch(e){notify(e.message);}}}
   onHover={setHover} hover={hover} hint={hint} snap rows={rows} duration={Math.max(1,clock.duration)} position={position} playing={playing}
   selected={selected} onSeek={t=>{jump(t);const i=rows.findIndex(c=>c.start<=t&&t<c.end);if(i>=0)pick(i);select(null);}} onSelect={go}
   onChange={patch} zoom={zoom} setZoom={setZoom} seekToken={token}/>
 </section></>;
}
