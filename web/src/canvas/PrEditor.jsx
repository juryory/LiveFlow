import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import CaptionPanel from './CaptionPanel';
import {issue,exportSrt} from './subtitles.mjs';
import './studio.css';
import './pr-editor.css';

function host(action,...values){
 const arg=v=>"'"+encodeURIComponent(String(v)).replace(/'/g,'%27')+"'";
 return new Promise((resolve,reject)=>{
  window.__adobe_cep__.evalScript('LiveFlowCaptions.run('+[action,...values].map(arg).join(',')+')',raw=>{
   try{
    const [status,...fields]=raw.split('|').map(decodeURIComponent);
    if(status!=='ok')throw Error(fields[0]||'PR 脚本连接失败，请重新打开面板');
    resolve(fields);
   }catch(e){reject(e)}
  });
 });
}
function engine(){
 const load=window.cep_node?.require?.bind(window.cep_node)||window.require;
 if(!load)throw Error('请在 Premiere 的扩展窗口中运行本助手');
 return load(load('url').fileURLToPath(new URL('engine.cjs',location.href).href));
}
const empty={past:[],rows:[],future:[]};
function Assistant(){
 const player=useRef(),job=useRef(),saved=useRef(),[data,set]=useState(null),[msg,note]=useState('选中时间轴中的一个音频片段，或打开已导出的对白文件。');
 const [busy,wait]=useState(false),[history,change]=useState(empty),[limit,setLimit]=useState(17),[position,time]=useState(0),[playing,play]=useState(false);
 const {rows,past,future}=history;
 const commit=next=>change({past:[...past.slice(-80),rows],rows:next,future:[]});
 const undo=()=>past.length&&change({past:past.slice(0,-1),rows:past[past.length-1],future:[rows,...future]});
 const redo=()=>future.length&&change({past:[...past,rows],rows:future[0],future:future.slice(1)});
 function seek(ms){player.current.currentTime=ms/1000;time(ms)}
 useEffect(()=>{
  const key=e=>{
   if(e.code!=='Space'||e.repeat||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)||!player.current)return;
   e.preventDefault();const v=player.current;v.paused?v.play().catch(e=>note(e.message)):v.pause();
  };
  window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);
 },[]);
 useEffect(()=>{if(!playing)return;
  let frame;function tick(){if(!player.current)return;time(Math.round(player.current.currentTime*1000));frame=requestAnimationFrame(tick)}
  tick();return()=>cancelAnimationFrame(frame);
 },[playing]);
 useEffect(()=>()=>{if(data)URL.revokeObjectURL(data.url)},[data]);
 function cancel(){if(job.current){job.current.cancel=true;job.current.stop?.()}}
 useEffect(()=>{window.addEventListener('unload',cancel);return()=>window.removeEventListener('unload',cancel)},[]);
 async function start(mode){
  if(data&&saved.current?.rows!==rows&&!confirm('当前字幕未保存，继续识别会替换当前内容。继续吗？'))return;
  player.current?.pause();wait(true);
  const signal=job.current={};
  try{
   const [file,id,from,to,offset,sequence]=await host(mode);
   if(!file)return;
   const source={file,id,start:+from,end:to?+to:null,offset:+offset,sequence};
   const {bytes,segments}=await engine().recognize(source,note,signal);
   if(signal.cancel)return;
   const blob=new Blob([new Uint8Array(bytes)],{type:'audio/wav'});
   const ctx=new OfflineAudioContext(1,1,16000);
   const duration=Math.round((await ctx.decodeAudioData(await blob.arrayBuffer())).duration*1000);
   const convert=x=>({start:Math.max(0,Math.round(x.start*1000)),end:Math.min(duration,Math.round(x.end*1000)),text:x.text});
   const cues=segments.map(convert).filter(c=>c.end>c.start);
   const words=segments.flatMap(x=>x.words||[]).map(convert).filter(x=>x.end>x.start);
   if(!cues.length)throw Error('没有有效字幕');
   saved.current=null;time(0);play(false);change({...empty,rows:cues});
   set({source,words,url:URL.createObjectURL(blob),clock:{duration}});
   note('已识别 '+cues.length+' 条 · '+words.length+' 个词 · 字幕时间相对选区起点');
  }catch(e){note(signal.cancel?'已取消':e.message)}finally{job.current=null;wait(false)}
 }
 async function write(insert){
  player.current.pause();wait(true);
  try{
   const invalid=rows.findIndex((c,i)=>issue(rows,i));
   if(invalid>=0)throw Error('第 '+(invalid+1)+' 条 · '+issue(rows,invalid));
   if(!saved.current||saved.current.rows!==rows){
    const path=engine().save(data.source,exportSrt(rows),{rows,words:data.words});
    saved.current={rows,path};
   }
   const {path}=saved.current;
   if(insert){
    if(saved.current.inserted)throw Error('当前版本已写入，请勿重复添加');
    await host('write',path,data.source.id,data.source.offset);
    saved.current.inserted=true;
   }
   note((insert?'已创建字幕轨 · ':'已保存 · ')+path);
  }catch(e){note(e.message)}finally{wait(false)}
 }
 return <main className="lf-studio pr-editor">
  <header><div><b>LiveFlow 字幕助手</b><small>本地 · Large-v2</small></div>
  <div><button disabled={busy} onClick={()=>start('selected')}>识别 PR 选中音频</button><button disabled={busy} onClick={()=>start('file')}>选择音频文件</button>
   {job.current&&<button onClick={cancel}>取消</button>}
   {data&&<><button disabled={busy||!rows.length} onClick={()=>write(false)}>保存 SRT</button><button className="lfx-primary" disabled={busy||!rows.length||!data.source.id} onClick={()=>write(true)}>写入 PR 字幕轨</button></>}</div>
  <p role="status" title={msg}>{msg}</p>
  {data&&<><small title={data.source.file}>{data.source.sequence||'无活动序列'} · {data.source.file.split(/[\\/]/).pop()} · 序列偏移 {data.source.offset.toFixed(2)}s</small>
  <audio key={data.url} controls ref={player} src={data.url} onPlay={()=>play(true)} onPause={()=>play(false)} onSeeked={e=>time(Math.round(e.target.currentTime*1000))}/></>}</header>
  {data?<CaptionPanel key={data.url} {...{rows,history,commit,undo,redo,player,limit,setLimit,playing,position,seek,clock:data.clock,words:data.words,mediaUrl:data.url}}/>:
   <section className="pr-empty"><h2>从对白开始</h2><p>选中单个原速片段时，仅识别素材的入出点范围，字幕自动对齐片段在序列中的位置。</p><p>多段剪辑、变速或增强语音请先导出整条对白 WAV，再选择音频文件。字幕从序列起点开始。</p><p>同目录保存 SRT 和词级 JSON，已有文件会保留。</p></section>}
 </main>
}
createRoot(document.getElementById('root')).render(<Assistant/>);
