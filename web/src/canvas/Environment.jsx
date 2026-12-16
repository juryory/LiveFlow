import React,{useEffect,useState} from 'react';
import {request} from './api';

export default function Environment() {
  const [info,setInfo]=useState(null);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  async function check(test=false) {
    setBusy(test?'正在加载模型并执行离线推理…':'正在检测本机环境…');
    setError('');
    try {
      setInfo(await request('/settings/environment',{method:'POST',body:JSON.stringify({test})}));
    } catch (reason) {setError(reason.message);}
    finally {setBusy('');}
  }
  useEffect(()=>{check();},[]);
  return <section className="lf-environment">
    <strong>本机环境检测</strong>
    {info && <dl>{[
      ['Python',info.python],['识别依赖',info.asr && 'faster-whisper 可用'],
      ['模型文件',info.model],['FFmpeg 与 ffprobe',info.media && '可用'],
      ['NVIDIA 显卡',info.gpu ? info.gpu+' · '+(info.memory/1024).toFixed(1)+' GB':'未检测到，检查驱动或使用 CPU'],
      ['CUDA',info.cuda?'可用':'不可用，可使用 CPU'],['推荐模式',info.mode],
    ].map(([name,value])=><div key={name}><dt>{name}</dt><dd className={value?'':'settings-error'}>{value || '请检查路径或依赖'}</dd></div>)}</dl>}
    <p>按已保存的路径检测。测试使用内置静音样本，不读取项目音频。</p>
    <div><button type="button" className="button" disabled={!!busy} onClick={()=>check()}>重新检测</button>
    <button type="button" className="button" disabled={!!busy || !info?.model || !info?.asr} onClick={()=>check(true)}>测试识别</button></div>
    <p role="status">{busy || error || (info?.tested===true?'模型推理通过':info?.tested===false?'测试失败，请检查模型、驱动和可用内存，或切换到内置环境。':'')}</p>
  </section>;
}
