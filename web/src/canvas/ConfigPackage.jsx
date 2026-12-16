import React,{useState} from 'react';
import {LockKeyhole,Download,Upload} from 'lucide-react';
import {downloadProject,request} from './api';

export function ServiceSummary({status}) {
  return <section className="service-summary">
    <strong>{status.expired?'配置已过期':'服务配置已加密'}</strong>
    <p>{status.until?'有效至 '+status.until+'（北京时间）':'未设置有效期'} · 云端文件管理{status.manageCos?'已开启':'已关闭'}</p>
    <div>{[['cos','云端存储'],['text','文本模型'],['image','图片模型']].map(([key,name])=>
      <span key={key}>{name} · {status[key]?'已配置':'未配置'}</span>)}</div>
  </section>;
}

export default function ConfigPackage({distribution,draft,disabled,onTransfer}) {
  const {desktop,managed}=distribution;
  const [install,setInstall]=useState(Boolean(managed));
  const [password,setPassword]=useState('');
  const [confirm,setConfirm]=useState('');
  const [file,setFile]=useState(null);
  const [until,setUntil]=useState('');
  const [manageCos,setManageCos]=useState(false);
  const [excluded,setExcluded]=useState([]);
  const [error,setError]=useState('');
  const options=draft.modelSources.flatMap(s=>s.models.map(m=>({id:JSON.stringify([s.id,m.id]),label:s.name+' / '+(m.label||m.id)})));
  const allowed=options.filter(m=>!excluded.includes(m.id)).map(m=>m.id);
  async function submit() {
    setError('');
    if (password.trim().length<12) return setError('请使用至少 12 位的独立强口令');
    if (!install && password!==confirm) return setError('两次输入的口令不一致');
    if (install && (!file || file.size>2800000)) return setError('请选择有效的 LiveFlow.config 文件');
    if (install && !window.confirm('将替换本机的云服务、模型和任务绑定，并使用配置包口令锁定设置。保留本机工具路径及已有项目。确认导入？')) return;
    await onTransfer(async()=>{
      try {
        const body=install?{password,bundle:JSON.parse(await file.text())}:{password,allowed,policy:{manageCos,until}};
        const data=await request('/settings/distribution/'+(install?'install':'seal'),{method:'POST',body:JSON.stringify(body)});
        if (!install) downloadProject(data,'LiveFlow.config');
        setPassword('');setConfirm('');
        return install?'installed':'exported';
      } catch (err) {setError(err instanceof SyntaxError?'文件不是有效的配置包':err.message);}
    });
  }
  return <section className="package-panel" onKeyDown={e=>{if(e.key==='Enter' && e.target.tagName==='INPUT')e.preventDefault();}}>
    {managed && <ServiceSummary status={managed}/>}
    <div className="settings-section-heading"><span>本地部署</span><h2>{install?'导入加密配置':'生成加密配置包'}</h2>
      <p>由管理员在接收电脑上输入口令。导入后该口令同时作为本机设置密码。请勿将口令交给普通用户。</p></div>
    {!managed && desktop && <div className="package-toggle">{['生成配置包','导入到本机'].map((label,i)=>
      <button key={label} type="button" aria-pressed={install===Boolean(i)} onClick={()=>{setInstall(Boolean(i));setPassword('');setConfirm('');setError('');}}>{label}</button>)}</div>}
    <fieldset disabled={disabled}>
      {install ? <label className="settings-field"><span>选择加密配置包</span><input type="file" accept=".config" onChange={e=>setFile(e.target.files[0])}/></label> : <>
        <strong>允许使用的模型</strong>
        <p>只打包勾选的模型。未选模型的任务绑定将清空。云服务凭据随配置包加密保存，本地工具路径不随包分发。</p>
        {options.length===0 && <p>当前未配置模型，可仅分发云端配置。</p>}
        {options.map(({id,label})=><label key={id} className="settings-checkbox"><input type="checkbox" checked={!excluded.includes(id)}
          onChange={e=>setExcluded(e.target.checked?excluded.filter(v=>v!==id):[...excluded,id])}/>{label}</label>)}
        <label className="settings-field"><span>服务有效期（北京时间，留空长期有效）</span><input type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
        <label className="settings-checkbox"><input type="checkbox" checked={manageCos} onChange={e=>setManageCos(e.target.checked)}/>允许用户浏览、下载和删除配置目录下的 COS 文件</label>
        <p>关闭后仍可上传工作流产物。到期后停止新的云端和 AI 调用。</p>
      </>}
      <div className="settings-fields">
        <label className="settings-field"><span>配置包口令</span><input type="password" autoComplete="new-password" minLength={12} maxLength={128} placeholder="至少 12 位" value={password} onChange={e=>setPassword(e.target.value)}/></label>
        {!install && <label className="settings-field"><span>确认配置包口令</span><input type="password" autoComplete="new-password" maxLength={128} value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>}
      </div>
      {error && <p className="settings-error" role="alert">{error}</p>}
      <button type="button" className="button primary" onClick={submit}>{install?<Upload size={15}/>:<Download size={15}/>}{install?'导入并锁定设置':'导出 LiveFlow.config'}</button>
      <p><LockKeyhole size={12}/> 仅限可信设备。掌握口令和文件即可解密，丢失口令无法找回。{disabled?'请先保存其他设置或等待当前操作完成。':''}</p>
    </fieldset>
  </section>;
}
