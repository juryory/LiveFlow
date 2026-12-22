import {tc50,byScore,markerList} from './pick-utils.mjs';
import React,{useState,useEffect,useMemo,useRef} from 'react';
import {ArrowLeft,AudioLines,Search,Play,Pause,Check,Copy,RotateCcw,CheckSquare,Square,ChevronLeft,ChevronRight} from 'lucide-react';
import {request,projectPath,assetContentUrl} from './api';
import './studio.css';
import './picks.css';
const name=x=>x.title||x.topic||x.summary||'未命名观点';
const fmt=t=>new Date(Math.max(0,t||0)*1000).toISOString().slice(11,19);
const stamp=tc50;
const lengthText=t=>Math.floor(t/60)+'分'+String(Math.floor(t%60)).padStart(2,'0')+'秒';
export default function Studio({projectId,nodeId,onClose}={}){
 const id=projectId||new URLSearchParams(location.search).get('project');
 const [data,setData]=useState(),[error,setError]=useState('');
 useEffect(()=>{(async()=>{
  const project=await request(projectPath(id));
  const node=nodeId?project.graph.nodes.find(n=>n.id===nodeId):['cut_board','cut_review'].map(k=>project.graph.nodes.find(n=>n.data.scriptKey===k&&project.runtime[n.id]?.status==='completed')).find(Boolean);
  const asset=project.runtime[node?.id]?.outputs?.[0];
  if(!asset)throw Error('当前项目没有可预览的选题审核结果');
  const response=await fetch(assetContentUrl(id,asset.refinedFrom||asset.id));
  if(!response.ok)throw Error('无法读取选片清单');
  const doc=await response.json();
  const audio=project.assets.find(a=>a.format==='mp3'&&a.sourceAssetIds?.includes(doc.sourceId));
  if(!doc.rows?.length&&!doc.units?.length&&!doc.rejected?.length)throw Error('当前项目暂无选题');
  setData({review:asset.refinedFrom||asset.id,id,doc,audio,src:assetContentUrl(id,doc.sourceId),project});
 })().catch(e=>setError(e.message));},[id,nodeId]);
 return <div className="lf-studio">{data?<Editor {...data} onClose={onClose}/>:<div className="lfx-load">{onClose&&<button onClick={onClose}>返回画布</button>}{error||'正在读取节目与选题…'}</div>}</div>;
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

function Editor({id,review,doc,project,audio,src,onClose}){
 const groups=useMemo(()=>[doc.rows,doc.rejected||[],doc.units||[]].map((g,j)=>g.filter(x=>x.end>x.start).map((x,i)=>({...x,k:j+'-'+i}))),[doc]);
 const all=useMemo(()=>groups.flat(),[groups]);
 const storage='lf-picks:'+id+':'+review;
 const [draft,save]=useState(()=>{try{return JSON.parse(localStorage.getItem(storage))||{}}catch{return {}}});
 const [saved,setSaved]=useState(true),[key,select]=useState(all[0].k),[tab,filter]=useState(0),[q,search]=useState('');
 const [now,time]=useState(all[0].start),[playing,play]=useState(false),[detail,info]=useState(false),[copied,notify]=useState('');
 const [speed,setSpeed]=useState(1),[error,fail]=useState('');
 const player=useRef(),list=useRef(),drag=useRef(),preview=useRef(false);
 const row=all.find(x=>x.k===key),edit=draft[key]||{},a=edit.a??row.start,b=edit.b??row.end;
 const [pending,setPending]=useState({}),[scoring,setScoring]=useState(false);
 const display=x=>draft[x.k]?.title||name(x);
 const rejected=groups[1].map(x=>({...x,score:x.score??draft[x.k]?.score})).sort(byScore);
 const missing=rejected.filter(x=>x.score==null);
 const chosen=all.filter(x=>draft[x.k]?.yes),sets=[groups[0],rejected,groups[2],chosen];
 const assist=body=>request(projectPath(id)+'/pick-assistant',{method:'POST',body:JSON.stringify(body)});
 async function suggest(){
  fail('');
  setPending(prev=>({...prev,[key]:true}));
  try{
   const transcript=doc.lines.filter(([s,e])=>s<b&&e>a).map(l=>l[2]).join('\n');
   const {titles}=await assist({action:'titles',topic:name(row),transcript,previous:edit.titles?.map(x=>x.title)});
   update(key,{titles,titleStart:a,titleEnd:b});
  }catch(e){fail(e.message)}
  finally{setPending(prev=>({...prev,[key]:false}))}
 }
 async function scoreMissing(){
  fail('');
  setScoring(true);
  try{
   for(let i=0;i<missing.length;i+=6){
    const batch=missing.slice(i,i+6);
    const {scores}=await assist({action:'scores',items:batch.map(x=>({title:name(x),summary:x.summary||x.reason}))});
    batch.forEach((x,j)=>update(x.k,{score:scores[j]}));
   }
  }catch(e){fail(e.message)}
  finally{setScoring(false)}
 }
 function downloadMarkers(){
  const rows=chosen.length?chosen:groups[0];
  const file=new Blob([markerList(rows,draft)],{type:'text/plain;charset=utf-8'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(file);
  link.download=project.name+'-智能打点.txt';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
 }
 const visible=sets[tab].filter(x=>[display(x),name(x),x.kind,x.reason,x.rejected,x.summary].join(' ').includes(q.trim()));
 const lo=Math.max(0,row.start-(edit.pre??20)),hi=Math.min(doc.duration,row.end+(edit.post??20));
 const earlier=()=>update(key,{pre:(edit.pre??20)+30});
 const later=()=>update(key,{post:(edit.post??20)+30});
 const mapTime=useMemo(()=>t=>t+lo,[lo]);
 const lines=useMemo(()=>doc.lines.flatMap(([s,e,text,who],i)=>s<hi&&e>lo?[{s,e,text,who:who??doc.turns?.[i]?.[2],i}]:[]),[lo,hi,doc]);
 const current=lines.find(l=>l.s<=now&&l.e>now);
 const percent=t=>Math.min(100,Math.max(0,(t-lo)/(hi-lo)*100))+'%';
 function update(k,patch){save(prev=>({...prev,[k]:{...prev[k],...patch}}))}
 function choose(k){player.current.pause();preview.current=false;select(k)}
 function seek(t){const v=player.current;if(!v)return;const n=Math.max(0,Math.min(doc.duration,t));v.currentTime=n;time(n)}
 function mark(side,t){
  const n=Math.round(Math.max(0,Math.min(doc.duration,t))*50)/50;
  if(side==='a'?n>b-.1:n<a+.1)return;
  update(key,{[side]:n,...(n<lo?{pre:row.start-n}:n>hi?{post:n-row.end}:{})});
 }
 function toggle(range=false){
  const v=player.current;
  if(!range&&!v.paused){v.pause();return}
  preview.current=range;
  if(range||now>=hi||now<lo)seek(range?a:lo);
  v.play().catch(()=>fail('无法播放原片，请检查视频编码'));
 }
 useEffect(()=>{try{localStorage.setItem(storage,JSON.stringify(draft));setSaved(true)}catch{setSaved(false)}},[draft,storage]);
 useEffect(()=>{seek(a)},[key]);
 useEffect(()=>{
  const el=list.current;
  if(!el)return;
  if(detail)el.scrollTop=0;
  else (el.querySelector('.lfx-current')||el.querySelector('.in-range'))?.scrollIntoView({block:'center'});
 },[key,detail]);
 useEffect(()=>{if(playing)list.current?.querySelector('.lfx-current')?.scrollIntoView({block:'nearest'})},[current?.i,playing]);
 useEffect(()=>{
  if(!playing)return;
  let frame,last=0;
  function tick(ts){const v=player.current;if(!v||v.paused)return;
   const end=preview.current?b:hi;
   if(v.currentTime>=end){v.pause();seek(end);return}
   if(ts-last>65){time(v.currentTime);last=ts}
   frame=requestAnimationFrame(tick);
  }
  frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame);
 },[playing,b,hi]);
 useEffect(()=>{
  function keydown(e){
   if(e.code==='Escape'&&onClose){onClose();return}
   if(e.ctrlKey||e.metaKey||e.altKey||/INPUT|TEXTAREA|SELECT/.test(e.target.tagName))return;
   if(!['KeyI','KeyO','Space','ArrowLeft','ArrowRight'].includes(e.code))return;
   e.preventDefault();
   if(e.code==='Space'){if(!e.repeat)toggle();return}
   if(e.code.startsWith('Arrow')){player.current.pause();seek(Math.min(hi,Math.max(lo,now+(e.code==='ArrowLeft'?-1:1)*(e.shiftKey?1:1/50))));return}
   mark(e.code==='KeyI'?'a':'b',player.current.currentTime);
  }
  window.addEventListener('keydown',keydown);return()=>window.removeEventListener('keydown',keydown)
 });
 function move(e,finish=false){
  const d=drag.current;if(!d||d.id!==e.pointerId)return;
  const r=e.currentTarget.getBoundingClientRect(),t=lo+(hi-lo)*Math.max(0,Math.min(1,(e.clientX-r.left)/r.width));
  if(d.side)mark(d.side,t);
  if(finish||!player.current.seeking)seek(t);else time(t);
  if(finish)drag.current=null;
 }
 const timer=useRef();
 async function copyTC(side,t){
  const value=typeof t==='string'?t:tc50(t);
  try{await navigator.clipboard.writeText(value)}
  catch{
   const field=document.createElement('textarea');field.value=value;document.body.appendChild(field);field.select();
   const ok=document.execCommand('copy');field.remove();
   if(!ok){window.prompt('请手动复制',value);return;}
  }
  notify(side);clearTimeout(timer.current);timer.current=setTimeout(()=>notify(''),1400);
 }
 const tcButton=(side,t,label)=><button className="pick-copy" title={'复制'+label+'时间码 · 50 fps'} aria-label={'复制'+label+'时间码'} onClick={()=>copyTC(side,t)}>{stamp(t)}{copied===side?<Check/>:<Copy/>}</button>;
 return <div className="pick">
  <header className="lfx-bar"><a href={'?project='+id} onClick={e=>{if(onClose){e.preventDefault();onClose()}}} title="返回工作流"><ArrowLeft/></a><span className="lfx-logo"><AudioLines/></span><b>LiveFlow</b><i/><strong>选片工作台</strong><span className="lfx-project">{project.name}</span><span className="lfx-space"/><small>{saved?'草稿已存至本机':'草稿未保存'}</small>
  <button className="pick-count" disabled={!chosen.length&&!groups[0].length} onClick={downloadMarkers}>
    {chosen.length?'下载已选打点':'下载入选打点'}
  </button>
  <button className="pick-count" onClick={()=>{filter(3);search('')}}>已选片 {chosen.length}</button>
  <span className="pick-fps" role="status">{copied?(copied==='a'?'入点':copied==='b'?'出点':'标题')+'已复制':'50 fps'}</span></header>
  <aside className="lfx-left">
   <div className="lfx-heading">选题库<span className="lfx-space"/><small>全片 {fmt(doc.duration)}</small></div>
   <div className="lfx-filter">{['AI 推荐','未入选','观点库','已选片'].map((t,i)=><button key={t} className={tab===i?'on':''} onClick={()=>{filter(i);search('');if(sets[i].length)choose(sets[i][0].k)}}>{t}<span>{sets[i].length}</span></button>)}</div>
   <label className="lfx-search"><Search/><input placeholder="搜索标题、观点或理由" value={q} onChange={e=>search(e.target.value)}/></label>
   {tab===2&&<small className="pick-help">从原片提取的观点片段，未经最终筛选。可回看原话，手动加入选片。</small>}
   {tab===1&&missing.length>0&&<button className="pick-count" disabled={scoring} onClick={scoreMissing}>{scoring?'AI 补评中，剩余 ':'AI 补评未打分的 '}{missing.length} 条</button>}
   <div className="lfx-list">{visible.map(x=>{
    const item=draft[x.k]||{},s=item.a??x.start,e=item.b??x.end;
    return <article key={x.k} className={key===x.k?'on':''}><button className="lfx-item" onClick={()=>choose(x.k)}>
     <div><span className="lfx-grade">{x.grade||'观点'}</span>{x.kind||x.expiry||'节目观点'}{(x.score??item.score)!=null?<b>{item.score!=null?'补评 ':''}{x.score??item.score} 分</b>:x.k.startsWith('1-')?<small>未评分</small>:null}</div>
     <strong>{display(x)}</strong><div><small>{fmt(s)} – {fmt(e)}</small>{lengthText(e-s)}</div></button>
     <button aria-label={item.yes?'移出选片':'加入选片'} aria-pressed={!!item.yes} onClick={()=>update(x.k,{yes:!item.yes})}>{item.yes?<CheckSquare/>:<Square/>}</button></article>
   })}{!visible.length&&<p>{tab===3?'勾选左侧选题卡片即可加入。':'没有匹配的选题'}</p>}</div>
  </aside>
  <section className="lfx-monitor">
   <div className="lfx-heading"><strong>{display(row)}</strong><span className="lfx-space"/><button className="pick-count" onClick={()=>update(key,{yes:!edit.yes})}>{edit.yes?<Check/>:'＋'}{edit.yes?'已选':'加入选片'}</button></div>
   <div className="lfx-stage"><video ref={player} src={src} playsInline preload="metadata" onLoadedMetadata={()=>seek(a)} onPlay={()=>play(true)} onPause={()=>play(false)} onClick={()=>toggle()} onError={()=>fail('无法读取原始视频')}/>{error&&<small>{error}</small>}</div>
   <div className="lfx-controls"><div><select aria-label="播放速度" value={speed} onChange={e=>{setSpeed(+e.target.value);player.current.playbackRate=+e.target.value}}>{[.5,1,1.25,1.5,2].map(t=><option key={t} value={t}>{t}×</option>)}</select><small>{stamp(now)}</small></div>
    <button className="lfx-play" title="播放原片 · 空格" onClick={()=>toggle()}>{playing?<Pause/>:<Play/>}</button>
    <div><button onClick={()=>toggle(true)}>试听选区</button></div></div>
  </section>
  <aside className="lfx-right"><div className="lfx-heading"><button className={!detail?'active':''} onClick={()=>info(false)}>原片逐字稿</button><button className={detail?'active':''} onClick={()=>info(true)}>选题分析</button></div>
   <div className="lfx-text" ref={list}>
    {detail?<div className="lfx-info">
     <section className="pick-titles">
      <div><strong>短视频标题推荐</strong><button disabled={pending[key]} onClick={suggest}>{pending[key]?'生成中…':edit.titles?'换一批':'生成 10 个标题'}</button></div>
      {edit.title&&<button onClick={()=>update(key,{title:null})}>恢复原标题</button>}
      {edit.titles&&(edit.titleStart!==a||edit.titleEnd!==b)&&<p>打点已调整，换一批可按新范围生成。</p>}
      {edit.titles?.map(({style,title})=><article key={title}>
       <div><small>{style}</small><button onClick={()=>copyTC(title,title)}>{copied===title?'已复制':'复制'}</button>
        <button disabled={edit.title===title} onClick={()=>update(key,{title})}>{edit.title===title?'已采用':'采用'}</button></div>
       <p>{title}</p>
      </article>)}
     </section>
     {[['未入选原因',row.rejected],['观点摘要',row.summary||name(row)],['选题依据',row.reason],['复核意见',row.note],['初始打点',stamp(row.start)+' – '+stamp(row.end)]].map(([t,v])=>v?<div key={t}><small>{t}</small><p>{v}</p></div>:null)}</div>:<>
    <button className="more" disabled={!lo} onClick={earlier}>↑ 查看更早的 30 秒</button>
    {lines.map(l=><div key={l.i} className={'lfx-line '+(l.e>a&&l.s<b?'in-range ':'')+(l===current?'lfx-current':'')}>
    <button onClick={()=>seek(Math.max(lo,l.s))}><small>{l.who==null?'原声':'说话人 '+l.who}<time>{stamp(l.s)}</time></small><span>{l.text}</span></button>
    <div><button title="以此句开头为入点" onClick={()=>mark('a',l.s)}>I</button><button title="以此句结尾为出点" onClick={()=>mark('b',l.e)}>O</button></div></div>)}
    <button className="more" disabled={hi>=doc.duration} onClick={later}>↓ 查看更晚的 30 秒</button></>}
   </div></aside>
  <section className="lfx-bottom"><div className="pick-tools">
   <button onClick={()=>mark('a',now)}>入点 <kbd>I</kbd></button>{tcButton('a',a,'入点')}<span>—</span><button onClick={()=>mark('b',now)}>出点 <kbd>O</kbd></button>{tcButton('b',b,'出点')}
   <b>{lengthText(b-a)}</b><span className="lfx-space"/><button onClick={()=>{update(key,{a:row.start,b:row.end,pre:20,post:20});seek(row.start)}}><RotateCcw/>恢复打点</button></div>
   <div className="pick-strip"><button title="扩展前后文" onClick={earlier}><ChevronLeft/>30s</button>
   <div className="pick-wave" onPointerDown={e=>{if(e.button||!e.isPrimary)return;e.preventDefault();player.current.pause();e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,side:e.target.dataset.side};move(e)}} onPointerMove={e=>move(e)} onPointerUp={e=>move(e,true)} onLostPointerCapture={()=>drag.current=null}>
   <div className="pick-rule">{Array.from({length:7},(_,i)=><small key={i}>{fmt(lo+(hi-lo)*i/6)}</small>)}</div>
   <Wave {...{id,audio,start:lo,end:hi,duration:doc.duration,mapTime,trackLen:hi-lo}}/>
   <div className="pick-bound" style={{left:percent(a),right:'calc(100% - '+percent(b)+')'}}><button data-side="a" aria-label="拖动入点">I</button><button data-side="b" aria-label="拖动出点">O</button></div>
   <div className="lfx-head" style={{left:percent(now)}}/></div>
   <button title="扩展前后文" onClick={later}>30s<ChevronRight/></button></div>
  </section>
 </div>
}
