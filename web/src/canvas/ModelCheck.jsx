import React,{useState,useRef} from 'react';
import defaults from '../../../shared/model-defaults.json';
import {request} from './api';

function useCheck(source,model){
  const [busy,setBusy]=useState(''),[result,setResult]=useState(null);
  const latest=useRef(null);
  React.useEffect(()=>{setResult(null);},[source.apiKey,source.baseUrl,source.protocol,model?.id]);
  latest.current=source;
  async function check(action,capability){
    if(busy)return;
    setBusy(capability||action);setResult(null);
    try{
      const {id,name,protocol,baseUrl,apiKey}=source;
      const data=await request('/settings/model-check',{method:'POST',body:JSON.stringify({
        source:{id,name,protocol,baseUrl,apiKey},model,action,capability
      })});
      if(latest.current!==source){setResult({message:'配置发生变化，请重新测试'});return;}
      setResult(data);
      return data;
    }catch(e){setResult({success:false,message:e.message});}
    finally{setBusy('');}
  }
  return {busy,result,check};
}
function Result({value:r}){
  if(!r)return null;
  const u=r.usage;
  return <div className={'lf-check-result '+(r.success?'ok':'bad')} role="status">
    {r.success?'✓ ':'! '}{r.message} {r.elapsed!=null&&' · '+r.elapsed+' ms'}
    {u&&<div>Token　输入 {u.input??'—'}　输出 {u.output??'—'}　推理 {u.reasoning??'—'}</div>}
    {r.testedAt&&<small>{new Date(r.testedAt).toLocaleString()}</small>}
  </div>;
}
export function SourceCheck({source,disabled,update}){
  const {busy,result,check}=useCheck(source);
  const [query,setQuery]=useState('');
  const models=result?.models||[];
  const hits=models.filter(m=>(m.id+' '+m.label).toLowerCase().includes(query.toLowerCase()));
  function add(m){
    const existing=source.models.find(x=>x.id===m.id);
    if(existing){
      const limits={...m.limits,...existing.limits};
      update({models:source.models.map(x=>x===existing?{...x,limits}:x)});
    }else update({models:[...source.models,m]});
  }
  return <div className="lf-source-check">
    <div className="lf-check-actions">
      <button type="button" className="button" disabled={disabled||!!busy} onClick={()=>check('connect')}>{busy==='connect'?'连接中…':'测试连接'}</button>
      <button type="button" className="button" disabled={disabled||!!busy} onClick={async()=>{
        setQuery('');
        const r=await check('list');
        if(r?.models?.length){
          const ids=new Set(r.models.map(m=>m.id));
          update({models:source.models.map(m=>({...m,listed:ids.has(m.id)}))});
        }
      }}>{busy==='list'?'正在获取…':'获取模型列表'}</button>
      <small>连接测试只访问模型列表接口。单项模型测试会实际调用，可能计费。</small>
    </div>
    <Result value={result}/>
    {models.length>0&&<details open className="lf-discovery"><summary>服务返回的模型 · {hits.length}</summary>
      <label className="settings-field"><input placeholder="搜索模型 ID 或名称" aria-label="搜索服务返回的模型" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div>{hits.map(m=>{
        const match=source.models.find(x=>x.id===m.id);
        const fill=match&&Object.keys(m.limits||{}).some(k=>!match.limits?.[k]);
        return <div key={m.id}><span>{m.id}</span><button className="button" type="button" disabled={disabled||!!match&&!fill||!match&&source.models.length>=200} onClick={()=>add(m)}>{match?fill?'补全容量':'已添加':'添加'}</button></div>;
      })}</div>
    </details>}
  </div>;
}
export function ModelCheck({source,model,disabled,update}){
  const {busy,result,check}=useCheck(source,model);
  const limits=model.limits||{};
  const set=(k,v)=>{
    const next={...limits};
    if(v==='')delete next[k];else next[k]=v;
    update({limits:next,lastTest:null});
  };
  async function test(cap){
    if(cap==='image'&&!window.confirm('将实际生成一张测试图片，可能产生费用。继续吗？'))return;
    const r=await check('model',cap);
    if(r)update({lastTest:{...r,capability:cap}});
  }
  const text=model.capabilities.includes('text');
  return <div className="lf-model-check">
    <div className="lf-check-actions">
      {['text','image'].filter(c=>model.capabilities.includes(c)).map(c=><button type="button" key={c} className="button" disabled={disabled||!!busy||!model.id.trim()} onClick={()=>test(c)}>{busy===c?'测试中…':c==='text'?'测试模型':'测试生图'}</button>)}
      <small>{model.lastTest?'保存设置后保留测试结果':'尚未测试'}</small>
    </div>
    {model.listed===false&&<small>最近的列表未包含此 ID，建议单独测试。部分网关只返回部分模型。</small>}
    {!busy&&<Result value={result&&!result.testedAt?result:model.lastTest}/>}
    <details><summary>模型参数与备用模型</summary>
      <div className="settings-fields">
      {[[ 'context','上下文容量（Token）',1024,2000000],['output','最大输出（Token）',1,1000000],['parallel','最大并发数',1,100],['timeout','超时（秒）',1,3600]].filter(([k])=>text||['parallel','timeout'].includes(k)).map(([k,label,min,max])=>
        <label className="settings-field" key={k}><span>{label}</span><input type="number" disabled={disabled} min={min} max={max} value={limits[k]??''} placeholder={defaults[k]?'默认 '+defaults[k]:'沿用默认'} onChange={e=>set(k,e.target.value===''?'':Number(e.target.value))}/></label>)}
      {text&&<label className="settings-field"><span>推理模式</span><select disabled={disabled} value={limits.reasoning||''} onChange={e=>set('reasoning',e.target.value)}>
        <option value="">沿用任务</option><option value="off">关闭（协议支持时）</option><option value="normal">普通</option><option value="deep">深度思考</option>
      </select></label>}
      <label className="settings-field"><span>同源备用模型</span><select disabled={disabled} value={limits.fallback||''} onChange={e=>set('fallback',e.target.value)}>
        <option value="">不启用</option>{source.models.filter(m=>m.id&&m.id!==model.id&&model.capabilities.some(c=>m.capabilities.includes(c))).map(m=><option key={m.id} value={m.id}>{m.label||m.id}</option>)}
      </select></label>
      </div><small>留空沿用节点或服务默认值。容量与输出是上限，仍受节点预算约束。启用备用模型后，主模型不可用时可能产生额外调用。测试只检查当前模型。</small>
    </details>
  </div>;
}
