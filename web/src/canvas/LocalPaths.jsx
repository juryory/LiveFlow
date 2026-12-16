import React, {useEffect,useState} from 'react';
import {request} from './api';

const labels = {
  PYTHON_PATH:'识别用 Python', WHISPER_MODEL_PATH:'Whisper 模型目录', FFMPEG_PATH:'FFmpeg',
  PYANNOTE_MODEL_PATH:'说话人模型目录', CHROME_PATH:'Chrome', YTDLP_PATH:'yt-dlp',
  RNNOISE_MODEL_PATH:'RNNoise 模型', DEEPFILTER_BIN:'DeepFilterNet'
};

export default function LocalPaths() {
  const [paths,setPaths]=useState(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    request('/settings/local-paths').then(setPaths).catch(error=>setMessage(error.message));
  },[]);
  async function save() {
    setBusy(true);
    try {
      setPaths(await request('/settings/local-paths',{method:'POST',body:JSON.stringify(paths.values)}));
      setMessage('路径已保存');
    } catch (error) {setMessage(error.message);}
    finally {setBusy(false);}
  }
  function update(patch) {
    setMessage('修改后请保存路径');
    setPaths({...paths,values:{...paths.values,...patch}});
  }
  return <details className="local-paths">
    <summary>本机工具与模型路径 · 无需登录</summary>
    <p>路径在本机明文保存，请勿填入密钥。建议使用完整路径。</p>
    {paths && <fieldset disabled={busy}>
      {Object.entries(labels).map(([key,title])=><label className="settings-field" key={key}>
        <span>{title}</span><input value={paths.values[key] || ''} onChange={e=>update({[key]:e.target.value})}/>
      </label>)}
      <div>
        {Object.keys(paths.bundled).length===3 && <button type="button" className="button" onClick={()=>update(paths.bundled)}>使用内置 Python、Whisper 和 FFmpeg</button>}
        <button className="button primary" type="button" onClick={save}>保存路径</button>
      </div>
    </fieldset>}
    <p role="status">{message}</p>
  </details>;
}
