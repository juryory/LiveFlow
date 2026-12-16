import React,{useEffect,useState,useRef} from 'react';
import {request,projectPath,assetContentUrl} from './api';
import {compile,reviewUnits} from '../../../shared/cut-timing.mjs';
import './cut-review.css';
import RejectedClips from './RejectedClips';

function timing(doc,row){
  try{return compile(doc,row);}catch(e){return {duration:0,error:e.message};}
}
export default function CutReview({project,node,busy,onClose,onFinish}){
  const [doc,setDoc]=useState(null),[index,setIndex]=useState(0),[error,setError]=useState('');
  const video=useRef(null);
  const [original,setOriginal]=useState(false),[query,setQuery]=useState('');
  const [sort,setSort]=useState(false);
  const [rejected,setRejected]=useState(false);
  const offset=(side,n)=>{
    const i=doc.lines.findIndex(([a,b])=>b>row.start&&a<row.end);
    let j=i;
    while(j+1<doc.lines.length&&doc.lines[j+1][0]<row.end)j++;
    const next=doc.lines[(side==='start'?i:j)+n];
    if(next&&next[0]<=(side==='start'?row.end:doc.duration)&&next[1]>=row.start){
      const value=next[side==='start'?0:1];
      if(side==='start'?value<row.end:value>row.start)update({[side]:value});
    }
  };
  const asset=project.runtime[node.id].outputs[0],assetId=asset.id;
  useEffect(()=>{
    const load=id=>request(projectPath(project.id)+'/assets/'+id+'/text').then(r=>JSON.parse(r.content));
    (async()=>{
      const doc=await load(asset.refinedFrom||assetId);
      if(asset.cutApproved){
        const saved=await load(assetId);
        doc.date=saved.date;
        doc.rows=doc.rows.map((row,i)=>{
          const match=saved.rows?.find(x=>x.id===row.id);
          if(saved.rows)return match||{...row,skip:true};
          const clip=saved.clips[i];
          if(!clip)return {...row,skip:true};
          const {start,end,guest,kind,expiry,title,subtitle}=clip;
          const edits={};
          for(const [t,,text] of clip.lines){
            const idx=doc.lines.findIndex(([a,b])=>Math.round(b*50)>Math.round(t*50)&&Math.round(a*50)<=Math.round(t*50));
            if(idx>=0)edits[idx]=text;
          }
          return {...row,start,end,guest,kind,expiry,title,subtitle,edits};
        });
      }
      setDoc(doc);
    })().catch(e=>setError(e.message));
  },[assetId,project.id]);
  const row=doc?.rows[index];
  const preview=rejected&&!!doc?.rejected?.length;
  useEffect(()=>{if(row&&video.current){video.current.pause();video.current.currentTime=row.start;}},[index,!!row,preview]);
  const update=patch=>{setError('');setDoc({...doc,rows:doc.rows.map((r,i)=>i===index?{...r,...patch}:r)});};
  const units=row?reviewUnits(doc,row):[];
  const speakers=doc?.turns?[...new Set(units.map(u=>u.speaker).filter(id=>id!=null))]:[];
  const colors=doc?.turns?[...new Set(doc.turns.map(t=>t[2]))]:[];
  const options=(doc?.rows||[]).map((r,i)=>({r,i})).filter(({r})=>query.trim().split(/\s+/).every(q=>
    [r.title,r.subtitle,r.guest,r.expiry,r.kind,r.grade,r.score,'说话人'+r.speaker].join(' ').toLowerCase().includes(q.toLowerCase())));
  if(sort)options.sort((a,b)=>(b.r.score||0)-(a.r.score||0));
  const chosen=doc?.rows.filter(r=>!r.skip)||[];
  const clip=row&&timing(doc,row);
  const invalid=chosen.find(r=>{const d=timing(doc,r).duration;return d<30||d>180;});
  const play=t=>{const el=video.current;el.currentTime=t;el.play().catch(()=>setError('浏览器无法播放原片，请核对视频编码。'));};
  const submit=async()=>{
    try{await onFinish({rows:chosen,date:doc.date,assetId});}catch(e){setError(e.message);}
  };
  return <div className="modal-overlay cut-mask"><div className="cut-dialog" role="dialog" aria-label="选题审核">
    <header><strong>选题审核</strong>{doc&&<label>录制日期 <input disabled={preview} type="date" value={doc.date} onChange={e=>setDoc({...doc,date:e.target.value})}/></label>}
    <button className="button" disabled={busy} onClick={onClose}>关闭</button></header>
    {!!doc?.rejected?.length&&<nav aria-label="选题分组" className="cut-tabs">
      <button aria-pressed={!preview} onClick={()=>setRejected(false)}>入选 · {doc.rows.length}</button>
      <button aria-pressed={preview} onClick={()=>setRejected(true)}>未入选 · {doc.rejected.length}</button>
    </nav>}
    {preview?<RejectedClips doc={doc} src={assetContentUrl(project.id,doc.sourceId)}/>:row?<main>
      <aside><p>{doc.local?'本地分段 · 请手动核对起收':'AI 推荐 · 请核对时效与原意'}</p>
        <input style={{width:'100%'}} aria-label="筛选选题" placeholder="标题、嘉宾、类型、时效、等级" value={query} onChange={e=>setQuery(e.target.value)}/>
        <button onClick={()=>setSort(!sort)}>{sort?'恢复顺序':'按传播分排序'} · 显示 {options.length} 条</button>
        {options.map(({r,i})=><div className={index===i?'cut-active':''} key={r.id}>
          <input type="checkbox" aria-label={'导出选题 '+r.id} checked={!r.skip} onChange={()=>setDoc({...doc,rows:doc.rows.map(x=>x===r?{...x,skip:!x.skip}:x)})}/>
          <button onClick={()=>setIndex(i)}>{r.id}. {r.title}<small>{r.grade&&r.grade+'级 · '}{r.score!=null&&r.score+' 分 · '}{r.suspect?.length>0&&'核对身份 · '}{r.expiry} · {r.kind} · {timing(doc,r).duration.toFixed(1)} 秒</small></button>
        </div>)}

      </aside>
      <section>
        <div className="cut-screen"><video ref={video} src={assetContentUrl(project.id,doc.sourceId)} playsInline preload="metadata" onLoadedMetadata={e=>{e.currentTarget.currentTime=row.start;}} onTimeUpdate={e=>{
          const v=e.currentTarget;if(v.paused)return;
          if(v.currentTime>=(original?row.end:clip.end??row.end)){v.pause();return;}
          const cut=!original&&clip.drop?.find(([a,b])=>v.currentTime>=a&&v.currentTime<b);
          if(cut)v.currentTime=cut[1];
        }}/></div>
        <button className="button" onClick={()=>play(original?row.start:clip.start??row.start)}>从头试听</button> <button className="button" onClick={()=>video.current.paused?video.current.play():video.current.pause()}>播放 / 暂停</button>
        <button className="button" onClick={()=>{video.current.pause();setOriginal(!original);video.current.currentTime=row.start;}}>{original?'原片 · 切换到粗剪':'剪后 · 对照原片'}</button>
        {doc.rough&&<><p>{row.reason} {row.note}</p>{!!row.suspect?.length&&<p role="alert">请核对说话人 · 句号 {row.suspect.join('、')}，确认后勾选导出。</p>}
          <div className="cut-fields">{[['start',-1,'开头加一句'],['start',1,'开头减一句'],['end',-1,'结尾减一句'],['end',1,'结尾加一句']].map(([k,n,t])=><button className="button" key={t} onClick={()=>offset(k,n)}>{t}</button>)}</div></>}
        {row.hints?.map(({side,time})=><button className="button" key={side} onClick={()=>update({[side]:time})}>采用静音{side==='start'?'起点':'终点'} {time}s</button>)}
        <p>剪后 {clip.duration.toFixed(2)} 秒 · 试听近似跳过删段</p>
        <div className="cut-fields">{['start','end'].map((k,i)=><label key={k}>{i?'结束秒':'开始秒'}<input type="number" min="0" max={doc.duration} step=".02" value={row[k]} onChange={e=>update({[k]:Number(e.target.value)})}/></label>)}</div>
        {doc.turns&&<>
          <label>单人输出 · 主讲人<select aria-label="主讲人" value={row.speaker} onChange={e=>update({speaker:e.target.value,guest:''})}>
            {!speakers.includes(row.speaker)&&<option value={row.speaker}>请重新选择</option>}
            {speakers.map(id=><option key={id} value={id}>说话人 {id}</option>)}
          </select></label>
          <small>已自动排除其他人或归属不明的 {units.filter(u=>u.excluded).length} 条字幕及对应音视频。切换主讲人后请核对标题与人名条。</small>
          {clip.error&&<p role="alert">{clip.error}</p>}
        </>}
        <label>嘉宾人名条<select value={row.guest} onChange={e=>update({guest:e.target.value})}><option value="">不显示 · 请核对镜头</option>{doc.guests.map(x=><option key={x}>{x}</option>)}</select></label>
      </section>
      <section>
        <div className="cut-fields">{['title','subtitle'].map((k,i)=><label key={k}>标题第{i+1}行<input value={row[k]} maxLength={16} onChange={e=>update({[k]:e.target.value})}/></label>)}</div>
        <div className="cut-fields"><label>时效<select value={row.expiry} onChange={e=>update({expiry:e.target.value})}>{['当日复盘','阶段观点','常青'].map(x=><option key={x}>{x}</option>)}</select></label>
        <label>内容类型<input value={row.kind} maxLength={20} onChange={e=>update({kind:e.target.value})}/></label></div>
        {(doc.wordCount||doc.wordGroups)&&<label>导出字幕（全部选题）
          <select aria-label="导出字幕粒度" value={row.captionMode||'phrases'} onChange={e=>{
            const captionMode=e.target.value;
            setDoc({...doc,rows:doc.rows.map(r=>({...r,captionMode}))});
          }}>
            <option value="words">逐词 · 每个词一条字幕</option>
            <option value="phrases">分句 · 按语义组合字幕</option>
          </select>
        </label>}
        <details>
          <summary>预览导出字幕分段</summary>
          <p>{row.captionMode==='words'?'逐词显示，每个时间段对应一条字幕。':row.breaks?.length?'按 AI 建议断句。改动原文后，请核对断点和时序。':'当前使用识别分段。'}</p>
          {clip.lines?.map(([a,b,text],i)=><div className="cut-line" key={i}><button onClick={()=>play(a)}>{a.toFixed(2)}</button><span>{text}</span></div>)}
        </details>
        <p>{doc.wordGroups&&row.captionMode==='words'?'按原始识别词显示，整句校正保留在分句版。灰色整句可切至分句版恢复。修改说话人作用于整句。':doc.wordCount?'已使用腾讯云词级时间，未对齐的句子保留整句。':''}点击秒数试听原话，取消勾选会剪掉对应音视频。</p>
        {units.map(({start:a,end:b,text:t,id:i,disabled,speaker,excluded,parent})=><div key={i} className="cut-line">
          <input type="checkbox" aria-label={'保留 '+t} disabled={disabled} checked={!disabled&&!row.omit.includes(i)} onChange={e=>update({omit:e.target.checked?row.omit.filter(n=>n!==i):[...row.omit,i]})}/>
          <button onClick={()=>play(a)}>{a.toFixed(2)}</button>
          {doc.rough&&doc.turns&&speaker!=null&&<select style={{maxWidth:90}} aria-label={'修正第'+(parent??i)+'句说话人'} value={speaker} onChange={e=>update({identities:{...row.identities,[parent??i]:e.target.value}})}>
            {colors.filter(v=>v!=null).map(v=><option key={v} value={v}>#{parent??i} · {v}</option>)}
          </select>}
          {doc.turns&&<span style={{borderLeft:'3px solid hsl('+(colors.indexOf(speaker)*137%360)+' 65% 55%)',paddingLeft:4,fontSize:12}}>{speaker??'归属不明'} · {excluded?'已排除':'主讲'}</span>}
          <input aria-label={'字幕 '+i} disabled={disabled||row.omit.includes(i)} maxLength={120} value={row.edits[i]??t} onChange={e=>update({edits:{...row.edits,[i]:e.target.value}})}/>
        </div>)}
      </section>
    </main>:<p>正在读取选题…</p>}
    {preview?<footer><span>只读预览 · 不改变已选的 {chosen.length} 条内容</span><button className="button" onClick={()=>setRejected(false)}>返回入选列表</button></footer>:<footer><span>{error||(!doc?.date?'请核对录制日期':invalid?'第 '+invalid.id+' 条需保留 30–180 秒并核对字幕':'确认后按所选字幕格式生成 PR 工程包')}</span>
    <button className="button primary" disabled={!!invalid||!doc?.date||!chosen.length||busy} onClick={submit}>确认并导出 {chosen.length} 条</button></footer>}
  </div></div>;
}
