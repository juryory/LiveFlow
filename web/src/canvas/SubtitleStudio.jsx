import React, {useMemo, useLayoutEffect, useEffect, useRef, useState} from 'react';
import {BoxSelect, ArrowLeft, Check, Download, Pause, Play, Repeat1, SkipBack, SkipForward, Undo2, Redo2, Scissors, Trash2, Merge, Save, AudioLines, Magnet, Volume2, ZoomIn, ZoomOut} from 'lucide-react';
import {request, projectPath, assetContentUrl} from './api';
import {wordTrack,wordsBetween,joinText,toolEdit,linked,toggleLink,mergeRange} from './subtitle-tools.mjs';
import {timingEdit,jumpPoint,shortcuts} from "./subtitle-keys.mjs";
import {measureCue,dragCue,clamp, readSrt, exportSrt, splitCue, stamp, parseTime, issue} from './subtitles.mjs';
import SubtitleTimeline from './SubtitleTimeline';
import './subtitle-studio.css';

const limitKey='liveflow-subtitle-limit';
function initialLimit(){
  try {
    const n=Number(localStorage.getItem(limitKey));
    if(Number.isSafeInteger(n)&&n>0)return n;
  } catch {}
  return 17;
}
function highlighted(text,metric){
  if(!metric||metric.end===text.length)return text;
  return <>{text.slice(0,metric.end)}<mark className="st-excess">{text.slice(metric.end)}</mark></>;
}

function WordList({words,position,onSeek}){
  const ref=useRef(null);
  const [top,setTop]=useState(0);
  const height=56;
  const active=words.findIndex(w=>w.end>position);
  useLayoutEffect(()=>{
    const list=ref.current;
    if(active<0)return;
    const y=active*height;
    if(y<list.scrollTop||y+height>list.scrollTop+list.clientHeight){
      list.scrollTop=Math.max(0,y-height);
      setTop(list.scrollTop);
    }
  },[active]);
  const start=Math.max(0,Math.floor(top/height)-4);
  const end=Math.min(words.length,start+Math.ceil(window.innerHeight/height)+10);
  return <div className="st-words-list" ref={ref} onScroll={e=>setTop(e.currentTarget.scrollTop)}>
    <div style={{height:start*height}}/>
    {words.slice(start,end).map((w,i)=><button key={i+start} style={{height,paddingBlock:4}} aria-pressed={active===i+start&&position>=w.start} onClick={()=>onSeek(w.start)}>
      <small>{start+i+1}</small><time>{stamp(w.start)}<br/>{stamp(w.end)}</time><span>{w.text}</span>
    </button>)}
    <div style={{height:(words.length-end)*height}}/>
  </div>;
}

function TimeBox({label, value, onChange, onError}) {
  const [input,setInput] = useState(stamp(value));
  useEffect(() => setInput(stamp(value)),[value]);
  return <input aria-label={label} value={input} onChange={e => setInput(e.target.value)}
    onBlur={() => {
      try {const next = parseTime(input); if (next !== value) onChange(next); setInput(stamp(next));}
      catch (error) {setInput(stamp(value)); onError(error.message);}
    }} onKeyDown={e => {if (e.key === 'Enter') {e.preventDefault(); e.currentTarget.blur();}}}/>;
}

export default function SubtitleStudio({snapshot, id, asset, audio, onFinish, onClose}) {
  const dialog = useRef(null), player = useRef(null), list = useRef(null), editor = useRef(null);
  const track = useRef(null), beforeEdit = useRef(null), previewEnd = useRef(null), tap = useRef(null), search = useRef(null);
  const [blockMode,setBlockMode] = useState(false);
  const [help,setHelp] = useState(false);
  const [tool,setTool] = useState('');
  const [hover,setHover] = useState(null);
  const box=tool==='box';
  const cut=Boolean(tool) && !box;
  const [range,setRange]=useState(null);
  const count=range ? range[1]-range[0]+1 : 1;
  const isSelected=i=>range ? i>=range[0] && i<=range[1] : i===selected;

  const [finding,setFinding] = useState(false);
  const history = useRef({past:[],future:[]});
  const [allWords,setAllWords]=useState([]);
  const [wordList,setWordList]=useState(false);
  const [showWords,setShowWords]=useState(true);
  const words=showWords?allWords:[];
  const [rows,setRows] = useState([]);
  const [limit,setLimit]=useState(initialLimit);
  const [limitText,setLimitText]=useState(()=>String(limit));
  const mirror=useRef(null);
  const metrics=useMemo(()=>rows.map(row=>measureCue(row.text,limit)),[rows,limit]);
  const over=useMemo(()=>metrics.flatMap((m,i)=>m.count>limit?[i]:[]),[metrics,limit]);
  function changeLimit(value){
    setLimitText(value);
    const n=Number(value);
    if(Number.isSafeInteger(n)&&n>0){
      setLimit(n);
      try { localStorage.setItem(limitKey,String(n)); } catch {}
    }
  }
  const [selected,setSelected] = useState(0);
  const [position,setPosition] = useState(0);
  const [seekToken,setSeekToken] = useState(0);
  const [playing,setPlaying] = useState(false);
  const [loop,setLoop] = useState(false);
  const [rate,setRate] = useState(1);
  const [duration,setDuration] = useState(0);
  const [snap,setSnap] = useState(true);
  const [zoom,setZoom] = useState(110);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const [draft,setDraft] = useState('');
  const [source,setSource] = useState(null);
  const [audioError,setAudioError] = useState('');
  const src = audio && assetContentUrl(snapshot.id,audio.id);
  const key = ['lf-subtitle',snapshot.id,asset.id,asset.updatedAt || asset.createdAt].join(':');
  const canResume = snapshot.graph.edges.some(edge => edge.source === id && (edge.sourceHandle || 'output') === 'output');
  const current = rows[selected];
  function syncMirror(){
    if(!editor.current||!mirror.current)return;
    mirror.current.style.width=(editor.current.clientWidth+2)+'px';
    mirror.current.scrollTop=editor.current.scrollTop;
  }
  useLayoutEffect(()=>{
    if(!editor.current)return;
    syncMirror();
    const observer=new ResizeObserver(syncMirror);
    observer.observe(editor.current);
    return ()=>observer.disconnect();
  },[selected,current?.text,limit]);
  const active = rows.findIndex(row => row.start <= position && position < row.end);
  const cueWords=i=>wordsBetween(words,rows[i].start,rows[i].end);
  let hint=null;
  if (cut && hover && rows[hover.index]) {
    try {hint=toolEdit(rows,hover.index,tool,hover.ratio,position,cueWords(hover.index));}
    catch (error) {hint={error:error.message};}
  }
  const length = Math.max(duration, rows.at(-1)?.end || 0, 1000);

  useEffect(() => {
    dialog.current.showModal();
    track.current?.focus({preventScroll:true});
    const cancelTap = () => {tap.current=null;setTool('');setHover(null);};
    window.addEventListener('blur',cancelTap);
    const controller = new AbortController();
    const transcript=snapshot.runtime[id]?.outputs?.find(o=>o.outputPort==='transcript'&&o.runId===asset.runId);
    if(transcript)fetch(assetContentUrl(snapshot.id,transcript.id),{signal:controller.signal})
      .then(r=>{if(!r.ok)throw Error();return r.json();})
      .then(data=>{
        const tokens=wordTrack(data);
        setAllWords(tokens);
        if(tokens.length)setZoom(200);
        else if(data.provider==='tencent')setMessage('这版识别结果没有可用词级时间，仅显示句级字幕');
      }).catch(()=>{if(!controller.signal.aborted)setMessage('无法读取词级时间，仍可精修句级字幕');});
    request(projectPath(snapshot.id)+'/assets/'+encodeURIComponent(asset.id)+'/text',{signal:controller.signal})
      .then(({content}) => {
        const initial = readSrt(content);
        setSource(initial);
        let saved;
        try {saved = JSON.parse(localStorage.getItem(key));} catch {}
        if (Array.isArray(saved) && saved.length && saved.every(row => row && typeof row.text === 'string' && Number.isSafeInteger(row.start) && Number.isSafeInteger(row.end))) {
          setRows(saved); setDraft('已恢复本机草稿');
        } else setRows(initial);
      }).catch(reason => {if (!controller.signal.aborted) setError(reason.message);});
    return () => {controller.abort();window.removeEventListener('blur',cancelTap);};
  }, []);
  function saveDraft() {
    if (!rows.length) return true;
    try {
      localStorage.setItem(key,JSON.stringify(rows));
      setDraft('草稿已存至本机');
      return true;
    } catch {setDraft('草稿保存失败，请导出备份');return false;}
  }
  useEffect(() => {
    if (!rows.length || !draft.includes('未保存')) return;
    const timer = setTimeout(saveDraft,650);
    const flush = () => saveDraft();
    window.addEventListener('pagehide',flush);
    return () => {clearTimeout(timer);window.removeEventListener('pagehide',flush);};
  },[rows,draft]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''),3200);
    return () => clearTimeout(timer);
  },[message]);
  useEffect(() => {
    if (!playing) return;
    let frame;
    function tick() {
      const el = player.current;
      let ms = Math.round(el.currentTime*1000);
      if (previewEnd.current != null && ms>=previewEnd.current) {
        const end=previewEnd.current;
        el.pause();seek(end);return;
      }
      if (loop && current && ms >= current.end) {
        ms = current.start; el.currentTime = ms/1000;
      }
      setPosition(ms);
      frame = requestAnimationFrame(tick);
    }
    tick();
    return () => cancelAnimationFrame(frame);
  },[playing,loop,current]);
  useEffect(() => {
    if (!range && playing && !loop && active >= 0 && document.activeElement !== editor.current) setSelected(active);
  },[playing,active,loop]);
  useEffect(() => {
    const container = list.current, row = container?.children[selected];
    if (!row) return;
    const box = row.getBoundingClientRect(), visible = container.getBoundingClientRect();
    if (box.top < visible.top) container.scrollTop -= visible.top-box.top;
    if (box.bottom > visible.bottom) container.scrollTop += box.bottom-visible.bottom;
  },[selected,wordList]);

  function seek(ms) {
    previewEnd.current=null;
    const next = clamp(ms,0,duration || length);
    if (src && player.current && duration) player.current.currentTime = next/1000;
    setPosition(next);
    setSeekToken(value => value+1);
  }
  function choose(i) {
    if (!rows[i]) return;
    setRange(null);setSelected(i); seek(rows[i].start);
  }
  function play() {
    const el = player.current;
    if (!el || !src) return;
    if (!el.paused) return el.pause();
    if (loop && current && (position < current.start || position >= current.end)) seek(current.start);
    el.play().catch(() => setAudioError('播放失败，请检查原始音频是否可用'));
  }
  function commit(next,index=selected,typing=false) {
    const h = history.current;
    if (!typing || h.index !== index || Date.now()-h.last > 800) {
      h.past.push({rows,selected});
      if (h.past.length>100) h.past.shift();
    }
    h.last = typing ? Date.now() : 0; h.index = index; h.future = [];
    setRange(null);setRows(next);setSelected(index);setDraft('未保存');setError('');
  }
  function step(back) {
    const h = history.current, target = (back ? h.past : h.future).pop();
    if (!target) return;
    (back ? h.future : h.past).push({rows,selected});
    h.last = 0;
    setRange(null);setRows(target.rows);setSelected(target.selected);setDraft('未保存');setError('');
    seek(target.rows[target.selected].start);
  }
  function update(i,cue,typing=false) {
    commit(rows.map((row,j) => j===i ? cue : row),i,typing);
  }
  function applyTool(index,ratio) {
    try {
      const at=player.current.paused ? position : Math.round(player.current.currentTime*1000);
      const result=toolEdit(rows,index,tool,ratio,at,cueWords(index));
      player.current.pause();
      commit(result.rows,result.index);
      if (result.time!=null) seek(result.time);
      setMessage('');
      setHover(null);
      if (['1','2','c'].includes(tool)) focusTrack(true);
    } catch (reason) {setMessage(reason.message);}
  }
  function split() {
    try {
      const [a,b] = splitCue(current,editor.current?.selectionStart,position);
      player.current?.pause();
      commit([...rows.slice(0,selected),{...a,linkAbove:current.linkAbove},{...b,linkBelow:current.linkBelow},...rows.slice(selected+1)],selected+1);
      seek(b.start);
      requestAnimationFrame(() => {editor.current?.focus();editor.current?.setSelectionRange(0,0);});
    } catch (failure) {setMessage(failure.message);}
  }
  function merge() {
    if (count>1) {
      commit(mergeRange(rows,...range),range[0]);
      seek(rows[range[0]].start);
      return;
    }
    const next = rows[selected+1];
    if (!next) return setMessage('已是最后一条字幕');
    commit([...rows.slice(0,selected),{...current,end:next.end,text:joinText(current.text,next.text),linkBelow:next.linkBelow},...rows.slice(selected+2)]);
  }
  function bind() {
    try {
      const index=selected===rows.length-1 ? selected-1 : selected;
      if (index<0) return setMessage('至少需要两条字幕才能绑定');
      const wasLinked=linked(rows,index);
      commit(toggleLink(rows,index,crypto.randomUUID()));
      setMessage('第 '+(index+1)+'、'+(index+2)+' 条字幕'+(wasLinked?'已解除绑定':'已绑定，可按住 5 / 6 修剪'));
      focusTrack(true);
    } catch (reason) {setMessage(reason.message);}
  }
  function remove() {
    if (rows.length<=count) return;
    const next = rows.filter((_,i) => !isSelected(i));
    const index = Math.min(selected,next.length-1);
    commit(next,index);seek(next[index].start);
  }
  function download(wordsOnly=false) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exportSrt(wordsOnly?allWords:rows)],{type:'text/plain;charset=utf-8'}));
    link.download = asset.name.replace(/\.srt$/i,'')+(wordsOnly?'-逐词原文.srt':'-精修.srt');
    link.click();setTimeout(() => URL.revokeObjectURL(link.href),1000);
  }
  async function finish(resume) {
    if (!rows.length || saving) return;
    const bad = rows.findIndex((_,i) => issue(rows,i));
    if (bad>=0) {choose(bad);setError('第 '+(bad+1)+' 条：'+issue(rows,bad));return;}
    player.current?.pause();
    setSaving(true);
    saveDraft();
    try {
      const next = await onFinish(id,{assetId:asset.id,revision:snapshot.revision,content:exportSrt(rows),resume});
      try { localStorage.removeItem(key); } catch {}
      onClose(next.run?.status === 'running' ? '精修字幕已保存，正在执行下游节点' : '已保存精修版本，原字幕已保留');
    } catch (reason) {setError(reason.message);setSaving(false);}
  }
  function close() {
    if (saving) return;
    if (draft && !saveDraft() && !window.confirm('本机保存失败，确定放弃修改？')) return;
    onClose();
  }
  function focusTrack(block=false) {
    setRange(null);setBlockMode(block);
    if (block) setTool('');
    track.current?.focus({preventScroll:true});
  }
  function selectBlock(i) {
    if (!rows[i]) return;
    focusTrack(true); choose(i);
  }
  function applyTiming(key, at, until) {
    try {
      const result = timingEdit(rows,key,at,selected,length,until);
      commit(result.rows,result.index);
      if (key==='3' || key==='4') setMessage((key==='3'?'开始时间 ':'结束时间 ')+stamp(at));
      if (key==='insert' && until == null) {
        focusTrack(true);
        requestAnimationFrame(()=>editor.current?.focus());
      }
    } catch (reason) {setMessage(reason.message);}
  }
  function release(e) {
    if (['5','6'].includes(tool) && (e.key===tool || e.code==='Digit'+tool || e.code==='Numpad'+tool)) {
      setTool('');setHover(null);return;
    }
    const press = tap.current;
    if (!press || press.key!==e.key.toLowerCase() || saving) return;
    tap.current=null;
    const end = Math.round(player.current.currentTime*1000);
    if (end>press.start) applyTiming('insert',press.start,end);
  }
  function findText(direction) {
    const term = search.current.value.trim().toLowerCase();
    if (!term) return;
    for (let n=1;n<=rows.length;n++) {
      const i = (selected+n*direction+rows.length)%rows.length;
      if (rows[i].text.toLowerCase().includes(term)) {choose(i);setMessage('');return;}
    }
    setMessage('没有找到匹配字幕');
  }
  function keys(e) {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.keyCode===229 || saving || !current) return;
    const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
    const editing = e.target.matches('input,textarea,select');
    const inText = e.target===editor.current;
    const inBlock = blockMode && e.target===track.current;
    const isPlaying = player.current && !player.current.paused;
    const at = isPlaying ? Math.round(player.current.currentTime*1000) : position;
    if (help) {
      if (key==='tab') e.preventDefault();
      if (key==='escape' || key==='?') {setHelp(false);focusTrack();e.preventDefault();}
      return;
    }
    if (mod && key==='s') saveDraft();
    else if (mod && key==='e') download();
    else if ((mod && key==='f') || key==='f3') {
      setWordList(false);setFinding(true);requestAnimationFrame(()=>{search.current?.focus();search.current?.select();});
    }
    else if (e.target===search.current && key==='enter') findText(e.shiftKey?-1:1);
    else if (e.target===search.current && key==='escape') {setFinding(false);focusTrack(true);}
    else if (inText && mod && key==='enter') split();
    else if (inText && (key==='escape' || (key==='enter' && !e.shiftKey))) {
      if (key==='escape' && beforeEdit.current?.index===selected && beforeEdit.current.text!==current.text) {
        update(selected,{...current,text:beforeEdit.current.text});
      }
      focusTrack(true);
    }
    else if (inText && mod && e.code==='Space') play();
    else if (editing && !inText) return;
    else if (mod && key==='z') step(!e.shiftKey);
    else if (mod && key==='y') step(false);
    else if (mod && key==='m') merge();
    else if (editing) return;
    else if (mod && key==='u') merge();
    else if (mod) return;
    else if (e.altKey && key==='delete') update(selected,{...current,text:''});
    else if (e.altKey) return;
    else if (e.repeat && !['arrowleft','arrowright','arrowup','arrowdown','[',']'].includes(key)) {
      e.preventDefault();return;
    }
    else if (key==='?') {player.current?.pause();setHelp(true);}
    else if (e.code==='Space') play();
    else if (key==='s') setSnap(value=>!value);
    else if (key==='b') bind();
    else if (['1','2','5','6'].includes(key)) {setTool(key);setMessage('');focusTrack();}
    else if (key==='c' || key==='r') {setTool(key==='c'?'c':'box');setMessage('');focusTrack();}
    else if (key==='a' || key==='v') {
      setTool('');
      if (active>=0) setSelected(active);
      focusTrack(active>=0);
    }
    else if (key==='escape' && (blockMode || tool)) {setTool('');focusTrack();}
    else if (key==='enter' && inBlock) {player.current?.pause();editor.current.focus();editor.current.select();}
    else if (key==='enter' && e.target===track.current) {player.current?.pause();applyTiming('insert',at);}
    else if (key==='3' || key==='4' || key==='t') applyTiming(key,at);
    else if (key==='j' || key==='k') {
      if (!isPlaying) setMessage('请先播放音频，再按住 J 或 K 打轴');
      else {
        if (tap.current) applyTiming('insert',tap.current.start,at);
        tap.current={key,start:at};
      }
    }
    else if (key==='f5') {
      if (src) {
        setLoop(false);seek(current.start);previewEnd.current=current.end;
        player.current.play().catch(()=>{previewEnd.current=null;setMessage('无法播放音频');});
      }
    }
    else if (key==='delete' && inBlock) remove();
    else if (key==='tab' && inBlock) selectBlock((selected+(e.shiftKey?-1:1)+rows.length)%rows.length);
    else if (key==='arrowup' || key==='arrowdown') selectBlock(selected+(key==='arrowup'?-1:1));
    else if (e.code==='BracketLeft' || e.code==='BracketRight') {
      const dir=e.code==='BracketLeft'?-1:1;
      if (inBlock) applyTiming(dir<0?'[':']',at);
      else seek(jumpPoint(rows,at,dir,isPlaying,e.shiftKey,length));
    }
    else if (key==='arrowleft' || key==='arrowright') {
      const dir=key==='arrowleft'?-1:1;
      const scale=Math.max(track.current.clientWidth/length,zoom/1000);
      const delta=dir*Math.max(1,Math.round((e.shiftKey?10:1)/scale));
      if (inBlock) {
        const cue=dragCue(rows,selected,'move',delta,length);
        if (cue.start!==current.start) {update(selected,cue);seek(cue.start);}
        else setMessage('已到相邻字幕或音频边界');
      } else seek(at+delta);
    }
    else return;
    e.preventDefault();
  }
  return <dialog className="subtitle-studio" ref={dialog} aria-label="字幕精修" onKeyDown={keys} onKeyUp={release} onCancel={e => {e.preventDefault();close();}}>
    <audio src={src} ref={player} preload="metadata" onLoadedMetadata={e => {
      if (Number.isFinite(e.target.duration)) setDuration(Math.round(e.target.duration*1000));
    }} onPlay={() => setPlaying(true)} onPause={() => {setPlaying(false);previewEnd.current=null;tap.current=null;}}
      onEnded={() => {if (loop && current) {seek(current.start);play();}}}
      onError={() => setAudioError('无法播放关联音频，请检查文件或浏览器解码支持')}/>
    <header className="st-header">
      <button onClick={close} disabled={saving}><ArrowLeft size={17}/>返回画布</button>
      <strong>字幕精修</strong><span title={asset.name}>{asset.name}</span>
      {allWords.length>0&&<button className="st-toggle-words" aria-pressed={showWords} onClick={()=>setShowWords(!showWords)} title={'原始识别时间 · '+allWords.length+' 个词，点击词块定位播放头'}>逐词时间轴 {showWords?'开':'关'}</button>}
      <small>{draft}</small>
      <button title="快捷键说明（?）" onClick={()=>{player.current?.pause();setHelp(true);}}>快捷键</button>
      <button disabled={!current || saving} onClick={saveDraft} title="保存到当前浏览器 Ctrl+S"><Save size={15}/>保存草稿</button>
      <button disabled={!current} onClick={()=>download()}><Download size={15}/>导出 SRT</button>
      {allWords.length>0&&<button title="导出整场原始识别词及时间，不包含精修改动" onClick={()=>download(true)}>逐词 SRT</button>}
      <button className="button" title="生成新的 SRT 版本，保留原始字幕。不会运行下游节点。" disabled={!current || saving} onClick={() => finish(false)}><Check size={15}/>完成精修</button>
      {canResume && <button className="button primary" disabled={!current || saving} onClick={() => finish(true)} title="保存新版本并执行依赖字幕的节点，可能产生模型调用费用"><Play size={14}/>完成并继续运行</button>}
    </header>
    <div className="st-main" inert={saving}>
      <section className="st-preview">
        <div className="st-screen">
          <small><AudioLines size={16}/>{audio?.name || '未找到关联音频，可继续编辑字幕'}</small>
          <strong>{highlighted(rows[active]?.text,metrics[active]) || (current ? '···' : '正在读取字幕…')}</strong>
          {hint ? <div className="st-cut-preview">{hint.error || <>
            <span>{hint.left}</span><b>│</b><span>{hint.right}</span>
            <small>{hint.hint} {hint.time!=null ? stamp(hint.time) : ' · 时间不变'}</small>
          </>}</div> : <span>{audioError || stamp(position)}</span>}
        </div>
        {current && <section className="st-edit">
          <div><strong>第 {selected+1} 条</strong>
            <span className={metrics[selected].count>limit?'st-over-count':'st-count'}>{metrics[selected].count} / {limit} 字</span>
            <TimeBox label="开始时间" value={current.start} onChange={start => update(selected,{...current,start})} onError={setMessage}/>
            <span>→</span><TimeBox label="结束时间" value={current.end} onChange={end => update(selected,{...current,end})} onError={setMessage}/>
          </div>
          <div className="st-composer" key={selected}>
            <div aria-hidden="true" ref={mirror} className="st-mirror">{highlighted(current.text,metrics[selected])}{'\u200b'}</div>
            <textarea ref={editor} onScroll={syncMirror} aria-label="编辑字幕" onFocus={()=>{beforeEdit.current={index:selected,text:current.text};history.current.last=0;}} value={current.text}
            onChange={e => update(selected,{...current,text:e.target.value},true)}/>
          </div>
          <small>{issue(rows,selected) || 'Enter 确认 · Esc 放弃 · Ctrl + Enter 分割 · Shift + Enter 换行'}</small>
        </section>}
      </section>
      <section className="st-list">
        <header><strong>{wordList?'原始词时间':'字幕列表'}</strong><span>{wordList?allWords.length:rows.length} 条</span>
          {allWords.length>0&&<button aria-pressed={wordList} style={{marginLeft:0}} onClick={()=>{setWordList(!wordList);setFinding(false);}}>{wordList?'返回分句':'逐词列表'}</button>}
          {wordList?<span>点击词语定位 · 左侧编辑所在句</span>:<>
          <label className="st-limit" title="按整条字幕计数，标点计入，空格和换行不计。仅提示，不截断。">字数上限
            <input type="number" aria-label="字幕字数上限" min="1" step="1" value={limitText}
              onChange={e=>changeLimit(e.target.value)} onBlur={()=>setLimitText(String(limit))}
              onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/>
          </label>
          {over.length>0&&<button className="st-next-over" title="跳到下一条超长字幕" onClick={()=>selectBlock(over.find(i=>i>selected)??over[0])}>超长 {over.length} 条 ↓</button>}
          {finding && <><input type="search" ref={search} aria-label="查找字幕" placeholder="查找字幕 · Enter 下一条"/><button onClick={()=>{setFinding(false);focusTrack(true);}}>关闭</button></>}
          <button disabled={!source} onClick={() => {if (window.confirm('恢复到打开时的正式字幕？可撤销。')) {commit(source,0);seek(0);}}}>恢复正式版</button></>}
        </header>
        {wordList?<WordList words={allWords} position={position} onSeek={ms=>{
          player.current?.pause();setRange(null);seek(ms);
          const i=rows.findIndex(r=>r.start<=ms&&r.end>ms);
          if(i>=0)setSelected(i);
        }}/>:<div ref={list}>{rows.map((row,i) => <button key={i} aria-pressed={isSelected(i)} className={issue(rows,i)?'invalid':''}
          onClick={() => selectBlock(i)} onDoubleClick={() => {editor.current.focus();editor.current.select();}}>
          <small>{i+1}{linked(rows,i) && <span title="已绑定下一条" className="st-link"> ↕</span>}</small><time>{stamp(row.start)}<br/>{stamp(row.end)}</time><span>{highlighted(row.text,metrics[i]) || '空字幕'}</span>
        </button>)}</div>}
      </section>
    </div>
    <div className="st-transport">
      <button title="上一条 ↑" onClick={() => choose(selected-1)}><SkipBack size={16}/></button>
      <button className="st-play" disabled={!src} aria-label={playing?'暂停':'播放'} onClick={play}>{playing?<Pause size={18}/>:<Play size={18}/>}</button>
      <button title="下一条 ↓" onClick={() => choose(selected+1)}><SkipForward size={16}/></button>
      <button title="循环播放当前字幕" aria-pressed={loop} onClick={() => {if (!loop) choose(selected);setLoop(!loop);}}><Repeat1 size={17}/></button>
      <time>{stamp(position)} <span>/ {stamp(duration || length)}</span></time>
      <select aria-label="播放速度" value={rate} onChange={e => {setRate(+e.target.value);player.current.playbackRate=+e.target.value;}}>
        {[.5,.75,1,1.25,1.5,2].map(r => <option key={r} value={r}>{r}×</option>)}
      </select>
      <label className="st-volume"><Volume2 size={15}/><input aria-label="音量" type="range" min="0" max="1" step="0.01" defaultValue="1" onChange={e => {player.current.volume=+e.target.value;}}/></label>
      <div className="st-spacer"/>
      <button title="撤销 Ctrl+Z" disabled={!history.current.past.length} onClick={() => step(true)}><Undo2 size={16}/></button>
      <button title="重做 Ctrl+Shift+Z" disabled={!history.current.future.length} onClick={() => step(false)}><Redo2 size={16}/></button>
      <button aria-pressed={box} title="拖动框选字幕 R" onClick={()=>{setTool(box?'':'box');focusTrack();}}><BoxSelect size={15}/>框选{count>1?' '+count:''}</button>
      <button disabled={!current} title="按文字光标和播放位置分割 Ctrl+Enter" onClick={()=>split()}><Scissors size={15}/>分割</button>
      <button disabled={count===1 && !rows[selected+1]} title={count>1?'合并所选字幕 Ctrl+U':'与下一条合并 Ctrl+U'} onClick={merge}><Merge size={15}/>合并</button>
      <button disabled={rows.length<=count} title="删除所选字幕 Delete" onClick={remove}><Trash2 size={15}/>删除</button>
      <div className="st-spacer"/>
      <button title="吸附到播放头和相邻字幕 S" aria-pressed={snap} onClick={() => setSnap(!snap)}><Magnet size={15}/>吸附</button>
      <button title="缩小时间轴"  onClick={() => setZoom(Math.max(10,zoom-30))}><ZoomOut size={16}/></button>
      <input type="range" min={10} max={600} aria-label="时间轴缩放" value={zoom} onChange={e => setZoom(+e.target.value)}/>
      <button title="放大时间轴" onClick={() => setZoom(Math.min(600,zoom+30))}><ZoomIn size={16}/></button>
    </div>
    <SubtitleTimeline textLimit={limit} onEdit={i=>{player.current?.pause();selectBlock(i);}} words={words} metrics={metrics} highlighted={highlighted} track={track} box={box} range={range} onBox={value=>{
      setRange(value);
      if (value) {
        player.current?.pause();
        setSelected(value[0]);setBlockMode(true);setTool('');
      }
    }} blockMode={blockMode} cut={cut} onCut={applyTool} onHover={setHover} hover={hover} hint={hint}
      focusTrack={focusTrack} snap={snap} rows={rows} selected={selected} src={src} duration={length} audioDuration={duration}
      position={position} playing={playing} onSelect={selectBlock} onSeek={ms => {
        seek(ms);
        const index = rows.findIndex(row => row.start<=ms && ms<row.end);
        if (index>=0) setSelected(index);
      }} onChange={(index,cue) => {update(index,cue);seek(cue.start);}} zoom={zoom} setZoom={setZoom} seekToken={seekToken}/>
    <footer className="st-hints">
      {box ? '框选 · 在时间轴横向拖动，松开选中字幕 · Esc 取消' : count>1 ? '已选 '+count+' 条 · Ctrl+U 合并 · Delete 删除 · Esc 取消' : tool==='1' || tool==='2' ? (tool==='1'?'前段并入上一句':'后段并入下一句')+' · 移动鼠标选字，点击确认 · Esc 取消' : tool==='c' ? (words.length?'切割 · 自动吸附到相邻词边界，点击确认':'切割 · 移动鼠标选字，点击确认 · 播放头在句内时按播放头切分') : cut ? '按住 '+tool+' · 点击字幕块修剪 · 松开返回选择' : blockMode ? '字幕块 · 双击原位编辑 · Enter 编辑 · [ / ] 调整起止 · Tab 下一条 · Esc 返回时间轴' : '时间轴 · Enter 插入 · 3 / 4 调整起止 · T 衔接 · C 切割'}
      　 ·　 空格 播放 / 暂停　 ·　 B 绑定相邻两句　 ·　 ? 快捷键
    </footer>
    {help && <div className="st-help" onClick={()=>{setHelp(false);focusTrack();}}>
      <section onClick={e=>e.stopPropagation()}>
        <header><strong>字幕精修快捷键</strong><button autoFocus onClick={()=>{setHelp(false);focusTrack();}}>关闭 Esc</button></header>
        <div>{shortcuts.map(([title,items]) => <section key={title}><h3>{title}</h3>
          {items.map(([key,text]) => <p key={key}><kbd>{key}</kbd><span>{text}</span></p>)}
        </section>)}</div>
        <small>切换到英文输入法使用字母快捷键。Mac 可用 ⌘ 替代 Ctrl。空白字幕需补齐文字才能完成精修。</small>
      </section>
    </div>}
    {(error || message) && <button role="alert" className="st-alert" onClick={() => {setError('');setMessage('');}}>{error || message}　×</button>}
    {saving && <div className="st-saving">正在保存精修版本…</div>}
  </dialog>;
}
