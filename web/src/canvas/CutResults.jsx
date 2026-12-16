import React,{useState,useEffect} from 'react';
import {assetContentUrl,request,projectPath} from './api';

export default function CutResults({project,outputs,onClose}){
  const [index,setIndex]=useState(0),[list,setList]=useState([]),[error,setError]=useState('');
  const port=id=>outputs.find(x=>x.outputPort===id)?.id;
  const link=id=>assetContentUrl(project.id,port(id));
  const clips=port('clips');
  useEffect(()=>{
    if(!port('output')&&port('list'))return <div className="modal-overlay cut-mask"><div className="cut-dialog" style={{maxWidth:560,height:'auto'}}>
    <header><strong>{port('pr')?'本机 PR 序列已就绪':'打点清单已生成'}</strong><button className="button" onClick={onClose}>关闭</button></header>
    {port('pr')&&<section>请在 PR 助手中读取最新批次并导入原声序列，勾选创建可编辑字幕。请保留原片及项目目录，本机模式不生成便携包。</section>}
    <footer><a className="button" href={link('list')+'?download=1'}>下载打点清单</a></footer>
  </div></div>;
  if(!clips)return;
    request(projectPath(project.id)+'/assets/'+port('clips')+'/content').then(data=>{
      setList(data.files.filter(f=>f.name.endsWith('.mp4')));
    }).catch(e=>setError(e.message));
  },[project.id,clips]);
  if(!clips)return <div className="modal-overlay cut-mask"><div className="cut-dialog" style={{maxWidth:600,height:'auto'}} role="dialog" aria-label="PR 工程包">
    <header><strong>PR 工程包已生成</strong><button className="button" onClick={onClose}>关闭</button></header>
    <section style={{padding:'12px 24px',lineHeight:1.7}}>
      <p>包含完整原视频、剪辑序列、对白、字幕和包装素材。未渲染 MP4 成片。</p>
      <p>在本机打开 Premiere 项目，进入「窗口 → 扩展 → LiveFlow 助手」，点击「读取最新批次」即可导入，无需再下载。</p>
      <p>跨电脑使用时，请完整解压，将 <b>LiveFlow.liveflow</b> 拖入助手面板，保留解压目录。</p>
    </section>
    <footer><a className="button" href={link('list')+'?download=1'}>选题清单</a>
      <a className="button primary" href={link('output')+'?download=1'}>下载 PR 工程包</a></footer>
  </div></div>;
  const video=list[index];
  const url=video&&link('clips')+'?file='+encodeURIComponent(video.name);
  return <div className="modal-overlay cut-mask"><div className="cut-dialog" role="dialog" aria-label="拆条成片">
    <header><strong>拆条成片 · {list.length} 条</strong><button className="button" onClick={onClose}>关闭</button></header>
    <main>
      <aside>{list.map((f,i)=><div key={f.name} className={index===i?'cut-active':''}><button onClick={()=>setIndex(i)}>{f.name}<small>{(f.size/1048576).toFixed(1)} MB</small></button></div>)}</aside>
      <section>{video&&<video controls playsInline src={url} style={{width:'100%',maxHeight:'100%'}}/>}</section>
      <section><h3>在 Premiere 里精修</h3>
        <p>完整解压新版工程包，将 LiveFlow.liveflow 拖入 PR 的「窗口 → 扩展 → LiveFlow 助手」，自动导入序列和可编辑字幕。请保留解压目录。</p>
        <p>本机也可以点「读取最新批次」。旧包请用「选择目录」打开 PR 文件夹。新版包包含原视频，分享前请核对内容。</p>
        <p>直接导入新版 All.xml 时字幕是独立图片。标题和人名条为独立图片。增强语音请在基本声音面板手动开启。</p>
        {video&&<><a className="button" href={url+'&download=1'}>下载 MP4</a> <a className="button" href={url.replace('.mp4','.srt')+'&download=1'}>下载 SRT</a></>}
        <p>{error}</p>
      </section>
    </main>
    <footer><a className="button" href={link('list')+'?download=1'}>选题清单</a>
    <a className="button primary" href={link('output')+'?download=1'}>下载全部成片和 PR 工程包</a></footer>
  </div></div>;
}
