import {byScore} from './pick-utils.mjs';
import React,{useEffect,useRef,useState} from 'react';

const clock=t=>new Date(Math.max(0,t)*1000).toISOString().slice(11,19);
const reason=c=>c.rejected||'未记录原因';
const category=c=>reason(c).length>22?'其他详细原因':reason(c);

export default function RejectedClips({doc,src}){
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('');
  const [selected,setSelected]=useState(null),[context,setContext]=useState(false);
  const [error,setError]=useState(''),[position,setPosition]=useState(null);
  const video=useRef(null),list=useRef(null);
  const counts=new Map();
  const terms=query.trim().toLowerCase().split(/\s+/);
  const matches=doc.rejected.map((c,i)=>({c,i})).sort((a,b)=>byScore(a.c,b.c)).filter(({c})=>{
    const key=category(c);
    counts.set(key,(counts.get(key)||0)+1);
    if(filter&&filter!==key)return false;
    const text=[c.title,c.topic,c.summary,c.grade,c.kind,c.expiry,c.rejected,c.reason,c.speaker].join(' ').toLowerCase();
    return terms.every(t=>text.includes(t));
  });

  const active=matches.find(m=>m.i===selected)||matches[0];
  const c=active?.c;
  const start=Math.max(0,(c?.start||0)-(context?15:0));
  const end=Math.min(doc.duration??Infinity,(c?.end||0)+(context?15:0));
  const lines=doc.lines.map(([a,b,text,speaker],i)=>({a,b,text,i,speaker:speaker??doc.turns?.[i]?.[2]})).filter(l=>l.a<end&&l.b>start);
  useEffect(()=>{
    setError('');setPosition(null);
    if(list.current)list.current.scrollTop=0;
    if(video.current){video.current.pause();video.current.currentTime=start;}
  },[active?.i,start,end]);
  const play=t=>{
    const el=video.current;
    setError('');
    if(t!=null||el.currentTime>=end||el.currentTime<start)el.currentTime=t??start;
    el.play().catch(e=>{if(e.name!=='AbortError')setError('无法播放原片，请检查原视频和浏览器编码支持。');});
  };
  return <main className="cut-rejected">
    <aside>
      <input aria-label="搜索未入选内容" placeholder="搜索标题、主题、理由、等级" value={query} onChange={e=>setQuery(e.target.value)}/>
      <select aria-label="按未入选原因筛选" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="">全部原因 · {doc.rejected.length}</option>
        {[...counts].map(([k,n])=><option key={k} value={k}>{k} · {n}</option>)}
      </select>
      <p>显示 {matches.length} 条 · 按评分降序</p>
      {matches.map(({c,i})=><div key={i} className={active.i===i?'cut-active':''}>
        <button aria-pressed={active.i===i} onClick={()=>setSelected(i)}>
          {c.title||c.topic||'候选 '+(i+1)}
          <small>{c.score==null?'未评分':c.score+' 分'} · {c.grade&&c.grade+'级 · '}{clock(c.start)} · {(c.end-c.start).toFixed(1)} 秒</small>
          <small className="cut-reject-tag">{reason(c)}</small>
        </button>
      </div>)}
    </aside>
    {c?<React.Fragment>
      <section key={'preview-'+active.i}>
        <div className="cut-screen"><video ref={video} src={src} playsInline preload="metadata"
          onLoadedMetadata={e=>{e.currentTarget.currentTime=start;}}
          onError={()=>setError('原片无法加载，请检查文件是否可用。')}
          onTimeUpdate={e=>{
            const v=e.currentTarget;
            if(!v.paused&&v.currentTime>=end){v.pause();v.currentTime=end;}
            setPosition(v.currentTime);
          }}/></div>
        <div className="cut-fields">
          <button className="button" onClick={()=>play(start)}>从头播放</button>
          <button className="button" onClick={()=>video.current.paused?play():video.current.pause()}>播放 / 暂停</button>
        </div>
        <label className="cut-context"><input type="checkbox" checked={context} onChange={e=>setContext(e.target.checked)}/>前后各看 15 秒</label>
        <p>原片 {clock(start)} – {clock(end)} · 保留插话和停顿</p>
        {error&&<p role="alert">{error}</p>}
        <div className="cut-reason"><b>未入选原因</b><p>{reason(c)}</p></div>
        {c.reason&&c.reason!==c.rejected&&<><b>候选理由</b><p>{c.reason}</p></>}
      </section>
      <section ref={list}>
        <strong>{c.title||c.topic||'未命名候选'}</strong>
        <p>{[c.grade&&c.grade+'级',c.kind,c.expiry,c.score!=null&&c.score+' 分',c.speaker!=null&&'说话人 '+c.speaker].filter(Boolean).join(' · ')}</p>
        {c.summary&&<p>{c.summary}</p>}
        <b>原始字幕 · {clock(c.start)} – {clock(c.end)}</b>
        <p>点击任一句从该处播放。灰色文字为片段前后的原话。</p>
        {lines.map(({a,b,text,speaker,i})=><button key={i} className={'cut-original-line'+(a>=c.end||b<=c.start?' outside':'')+(position!=null&&position>=a&&position<b?' cut-active':'')} onClick={()=>play(Math.max(a,start))}>
          <small>{clock(a)}<br/>{speaker!=null?'说话人 '+speaker:'未标注'}</small><span>{text}</span>
        </button>)}
        {!lines.length&&<p>这段时间内没有对应字幕。</p>}
      </section>
    </React.Fragment>:<section>没有匹配的候选，请调整搜索条件。</section>}
  </main>;
}
