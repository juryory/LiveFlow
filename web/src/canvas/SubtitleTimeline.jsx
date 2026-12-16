import React, {useEffect, useRef, useState} from 'react';
import {wordsBetween,selectRange} from './subtitle-tools.mjs';
import {clamp, dragCue, measureCue, stamp} from './subtitles.mjs';
import {Check, X} from 'lucide-react';

function CueEditor({cue, x, limit, onFinish}) {
  const [text,setText]=useState(cue.text);
  const {count}=measureCue(text,limit);
  const done=useRef(false);
  function finish(save, restoreFocus=true) {
    if (done.current) return;
    done.current=true;
    onFinish(save ? text : cue.text,restoreFocus);
  }
  return <div className="st-inline" style={{left:`clamp(0px, ${x}px, 100% - 430px)`}}
    onPointerDown={e=>e.stopPropagation()}
    onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) finish(true,false);}}
    onKeyDown={e=>{
      e.stopPropagation();
      if (e.nativeEvent.isComposing || e.keyCode===229) return;
      if (e.key==='Escape' || (e.key==='Enter' && !e.shiftKey && e.target.tagName==='TEXTAREA')) {
        e.preventDefault();
        finish(e.key==='Enter');
      }
    }}>
    <textarea autoFocus rows={1} aria-label="时间轴字幕文字" value={text}
      style={{height:text.includes('\n') ? 52 : 30}}
      onFocus={e=>e.target.select()} onChange={e=>setText(e.target.value)}/>
    <small className={count>limit?'st-over-count':''}>{count} / {limit}</small>
    <button type="button" title="确认 (Enter)" onClick={()=>finish(true)}><Check size={17}/></button>
    <button type="button" title="取消 (Esc)" onClick={()=>finish(false)}><X size={17}/></button>
  </div>;
}

function Wave({external,src, duration, width, offset, scale, height}) {
  const ref = useRef(null);
  const [decoded, setPeaks] = useState(null);
  const peaks=external||decoded;
  const [error, setError] = useState('');
  useEffect(() => {
    if (!src || !duration) return;
    const controller = new AbortController();
    async function load() {
      if (duration > 7200000) throw new Error('音频超过两小时，已关闭波形预览');
      const response = await fetch(src, {signal:controller.signal});
      if (!response.ok || Number(response.headers.get('content-length')) > 256*1024**2) throw new Error('无法加载波形或音频过大');
      const ctx = new OfflineAudioContext(1,1,8000);
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      const samples = buffer.getChannelData(0);
      const values = new Float32Array(Math.ceil(samples.length/40));
      let max = .001;
      for (let i=0;i<samples.length;i++) {
        const value = Math.abs(samples[i]), j = Math.floor(i/40);
        if (value > values[j]) values[j] = value;
        if (value > max) max = value;
      }
      setPeaks(values.map(v => Math.sqrt(v/max)));
    }
    load().catch(reason => {if (!controller.signal.aborted) setError(reason.message || '波形解码失败');});
    return () => controller.abort();
  }, [src,duration]);
  useEffect(() => {
    if (!peaks) return;
    const canvas = ref.current, ratio = window.devicePixelRatio || 1;
    canvas.width = width*ratio;
    canvas.height = height*ratio;
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    ctx.fillStyle = '#50bba9';
    for (let x=0;x<width;x+=2) {
      let peak = 0;
      const from = Math.floor((offset+x)/scale/5);
      const to = Math.ceil((offset+x+2)/scale/5);
      for (let j=from;j<to;j++) peak = Math.max(peak,peaks[j] || 0);
      const h = Math.max(1,peak*(height-4));
      ctx.fillRect(x,(height-h)/2,1.5,h);
    }
  }, [peaks,width,height,offset,scale]);
  return peaks ? <canvas ref={ref} style={{width,height}}/> : <span className="st-wave-loading">{error || (src ? '正在解析波形…' : '没有关联音频')}</span>;
}

export default function SubtitleTimeline({peaks,words=[],metrics,highlighted,track,box,range,onBox,blockMode,focusTrack,cut,onCut,onHover,hover,hint,snap, rows, duration, audioDuration, src, position, playing, selected, onSeek, onSelect, onChange, zoom, setZoom, seekToken, textLimit, onEdit}) {
  const [editing,setEditing]=useState(null);
  const drag = useRef(null), mouse=useRef(null);
  const [bounds,setBounds] = useState({width:1,height:150});
  const [offset,setOffset] = useState(0);
  const [preview,setPreview] = useState(null);
  const [selection,setSelection]=useState(null);
  const visibleRange=selection ? selection.range : range;
  const {width,height} = bounds;
  const scale = Math.max(width/duration, zoom/1000);
  const limit = Math.max(0,duration*scale-width);
  const left = clamp(offset,0,limit);
  const visibleWords=wordsBetween(words,left/scale,(left+width)/scale);
  const playX = position*scale-left;
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBounds(entry.contentRect));
    observer.observe(track.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (playing && (playX < 0 || playX >= width-10)) setOffset(clamp(position*scale-width*.18,0,limit));
  }, [position,playing,scale,width,limit,playX]);
  useEffect(() => {
    if (playX < 0 || playX >= width-5) setOffset(clamp(position*scale-width*.25,0,limit));
  }, [seekToken,zoom]);
  useEffect(() => {
    const el = track.current;
    const wheel = event => {
      event.preventDefault();
      if (event.shiftKey || Math.abs(event.deltaX)>Math.abs(event.deltaY)) {
        setOffset(clamp(left+(event.deltaX || event.deltaY),0,limit));
        return;
      }
      const x = event.clientX-el.getBoundingClientRect().left;
      const next = clamp(Math.round(zoom*(event.deltaY > 0 ? .8 : 1.25)),10,600);
      setOffset(Math.max(0,(left+x)*Math.max(width/duration,next/1000)/scale-x));
      setZoom(next);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return () => el.removeEventListener('wheel',wheel);
  },[scale,zoom,left,duration,width,limit,setZoom]);
  const tick = [100,200,500,1000,2000,5000,10000,30000,60000].find(v => v*scale>=85) || 120000;
  const marks = [];
  for (let ms=Math.ceil(left/scale/tick)*tick;ms<(left+width)/scale;ms+=tick) {
    marks.push(<span className="st-tick" key={ms} style={{left:ms*scale-left}}>{stamp(ms).slice(ms>=3600000?0:3,tick<1000?10:8)}</span>);
  }
  function targetAt(event) {
    const block=event.target.closest('[data-cue]');
    if (!block) return null;
    const rect=block.getBoundingClientRect();
    return {index:Number(block.dataset.cue),ratio:clamp((event.clientX-rect.left)/rect.width,0,1)};
  }
  useEffect(() => {
    onHover(null);
    if (cut) {
      const block=track.current?.querySelector('[data-cue]:hover');
      const x=mouse.current;
      if (block && x!=null) onHover(targetAt({target:block,clientX:x}));
    }
  },[left,scale,rows,cut]);
  function pointer(event,finish) {
    if (!drag.current) return;
    const {x,index,mode} = drag.current;
    if (mode==='box') {
      const origin=track.current.getBoundingClientRect().left;
      const a=clamp(x-origin,0,width), b=clamp(event.clientX-origin,0,width);
      const hit=selectRange(rows,(left+a)/scale,(left+b)/scale);
      if (finish) { setSelection(null);onBox(hit); }
      else setSelection({start:Math.min(a,b),width:Math.abs(b-a),range:hit});
    } else if (index === undefined) {
      onSeek(Math.round((left+event.clientX-track.current.getBoundingClientRect().left)/scale));
    } else {
      let delta = Math.round((event.clientX-x)/scale);
      if (snap && delta && !event.altKey) {
        const edges = mode ? [rows[index][mode]] : [rows[index].start,rows[index].end];
        const targets = [rows[index-1]?.end ?? 0,rows[index+1]?.start ?? duration,position];
        const distances = edges.flatMap(edge => targets.map(target => target-edge-delta));
        const correction = distances.sort((a,b) => Math.abs(a)-Math.abs(b))[0];
        if (Math.abs(correction)*scale <= 5) delta += correction;
      }
      const cue = dragCue(rows,index,mode,delta,duration);
      if (!finish) setPreview({index,cue});
      else if (delta) onChange(index,cue);
      else onSelect(index);
    }
    if (finish) { drag.current = null; setPreview(null); }
  }
  return <div className="st-timeline">
    <div className={'st-track'+(words.length?' st-with-words':'')+(cut || box?' st-cut':'')} ref={track} tabIndex={0} aria-label="字幕时间轴"
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();

        const token=e.target.closest('[data-word-start]');
        if(token&&!box){focusTrack(false);onSeek(Number(token.dataset.wordStart));return;}
        const block = e.target.closest('[data-cue]');
        if (box) {
          focusTrack(false);
          track.current.setPointerCapture(e.pointerId);
          drag.current={x:e.clientX,mode:'box'};
          pointer(e,false);
          return;
        }
        focusTrack(!!block && !cut);
        if (cut && block) {
          const {index,ratio}=targetAt(e);
          onCut(index,ratio);
          return;
        }
        // Keep native double-clicks on the cue while capturing drags outside it.
        (block || track.current).setPointerCapture(e.pointerId);
        drag.current = {x:e.clientX,index:block ? Number(block.dataset.cue) : undefined,mode:e.target.dataset.mode};
        if (!block) pointer(e,false);
      }} onPointerMove={e => {
        mouse.current=e.clientX;
        if (!drag.current && cut) onHover(targetAt(e));
        pointer(e,false);
      }} onPointerLeave={()=>onHover(null)} onPointerUp={e => pointer(e,true)}
      onPointerCancel={() => {drag.current = null; setPreview(null);setSelection(null);}}>
      {marks}
      <div className="st-wave"><Wave external={peaks} src={src} duration={audioDuration} offset={left} scale={scale} width={width} height={Math.max(1,height-88-(words.length?30:0))}/></div>
      {visibleWords.map((word,i)=><div key={word.start+'-'+i} data-word-start={word.start}
        className={'st-word'+(position>=word.start&&position<word.end?' speaking':'')}
        title={word.text+' · '+stamp(word.start)+' – '+stamp(word.end)}
        style={{left:word.start*scale-left,width:Math.max(2,(word.end-word.start)*scale-1)}}>{word.text}</div>)}
      {rows.map((row,i) => {
        const cue = preview?.index === i ? preview.cue : row;
        if (preview?.index!==i && (cue.start*scale > left+width || cue.end*scale < left)) return null;
        return <div key={i} className={'st-block '+((visibleRange ? i>=visibleRange[0] && i<=visibleRange[1] : i===selected && blockMode)?'active':'')} data-cue={i}
          onDoubleClick={e=>{
            if (cut || box) return;
            onEdit(i);
            setEditing(i);
          }}
          title={cut || box ? undefined : stamp(cue.start)+' – '+stamp(cue.end)+'  '+cue.text+' · 双击编辑'}
          style={{left:cue.start*scale-left,width:Math.max(3,(cue.end-cue.start)*scale-2)}}>
          {cut && hover?.index===i && !hint?.error && <div className="st-word-marker" style={{left:(words.length&&hint?.time!=null?(hint.time-cue.start)/(cue.end-cue.start):hover.ratio)*100+'%'}}/>}
          <i data-mode="start"/><span>{highlighted(cue.text,metrics[i])}</span><i data-mode="end"/>
        </div>;
      })}
      {selection && <div className="st-marquee" style={{left:selection.start,width:selection.width}}/>}
      {hint?.time!=null && <div className="st-cut-marker" style={{left:hint.time*scale-left}}/>}
      <div className="st-playhead"  style={{left:playX}}/>
      {editing!==null && rows[editing] && <CueEditor key={editing} cue={rows[editing]}
        x={rows[editing].start*scale-left} limit={textLimit} onFinish={(text,restoreFocus)=>{
          setEditing(null);
          if (text!==rows[editing].text) onChange(editing,{...rows[editing],text});
          if (restoreFocus) focusTrack(true);
        }}/>}
    </div>
    <input type="range" aria-label="滚动时间轴" min={0} max={Math.ceil(limit)} value={left} onChange={e => setOffset(+e.target.value)}/>
  </div>;
}
