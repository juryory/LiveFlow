import React,{useEffect,useState} from 'react';
import {request} from './api';

export default function LanPanel(){
  const [info,setInfo]=useState(null);
  const [address,setAddress]=useState('');
  const [port,setPort]=useState(3010);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    request('/settings/lan').then(data=>{
      setInfo(data);
      setAddress(data.interfaces[0]?.address || '');
    }).catch(e=>setMessage(e.message));
  },[]);
  async function toggle(){
    setBusy(true);
    setMessage('');
    try {
      const data=await request('/settings/lan',{method:'POST',body:JSON.stringify({enabled:!info.enabled,address,port:Number(port)})});
      setInfo(data);
    } catch(e){setMessage(e.message);}
    finally{setBusy(false);}
  }
  async function copy(value,label){
    try{await navigator.clipboard.writeText(value);setMessage(label+'已复制');}
    catch{setMessage('请选中文本手动复制');}
  }
  return <>
    <div className="settings-section-heading"><span>共享工作台</span><h2>局域网访问{info?.enabled?' · 已开启':''}</h2>
    <p>同一网段的电脑可通过浏览器使用本机工作台。系统设置和 COS 文件管理仅在主机开放。</p></div>
    <p className="settings-note">仅限可信内网，HTTP 传输未加密。持码者可以查看、下载、修改和删除所有项目及素材，也可以运行付费任务。请避免同时编辑同一项目。</p>
    <div style={{display:'grid',gap:16,maxWidth:560,marginTop:20}}>
    {info && (info.enabled ? <>
      {[[info.url,'访问地址'],[info.code,'访问码']].map(([value,label])=><div key={label} style={{display:'flex',gap:10,alignItems:'end'}}>
        <label className="settings-field" style={{flex:1}}><span>{label}</span><input readOnly value={value} onFocus={e=>e.target.select()}/></label>
        <button type="button" className="button" onClick={()=>copy(value,label)}>复制{label}</button>
      </div>)}
      <p className="settings-note">登录有效期 12 小时。关闭后所有远程连接会断开，重新开启将生成新访问码。已开始的任务继续在主机运行。</p>
    </> : <>
      <label className="settings-field"><span>主机网卡</span><select value={address} onChange={e=>setAddress(e.target.value)}>
        {info.interfaces.map(i=><option key={i.address} value={i.address}>{i.name} · {i.address}</option>)}
      </select></label>
      {!info.interfaces.length && <p>未检测到局域网 IPv4 地址，请连接网络后重新打开此页。</p>}
      <label className="settings-field"><span>共享端口</span><input type="number" min="1024" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label>
    </>)}
    {info && <button className="button primary" style={{justifySelf:'start'}} type="button" disabled={busy||(!info.enabled&&!address)} onClick={toggle}>{info.enabled?'关闭共享':'开启局域网访问'}</button>}
    {message && <p role="status">{message}</p>}
    </div>
  </>;
}
