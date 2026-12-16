'use strict';
// Keep the extracted XML untouched. Premiere will resolve the copied paths
// from this machine, even when the original workstation is unavailable.
function loadLiveFlowProject(filename){
  if(!filename||!/^([a-z]:[\\/]).+\.liveflow$/i.test(filename))throw Error('请先解压工程包，再拖入其中的 LiveFlow.liveflow 文件。');
  const root=filename.replace(/\\/g,'/').replace(/\/[^/]+$/,'');
  const manifest=JSON.parse(file(filename));
  if(manifest.format!=='liveflow-premiere'||manifest.version!==1||
     !Array.isArray(manifest.sequences)||!manifest.sequences.length||manifest.sequences.length>20||
     !manifest.sequences.every((k,i)=>k===('0'+(i+1)).slice(-2))||
     !/^[^\\/:*?"<>|]+[.](mp4|mov|mxf|avi|mkv|webm|m4v|ts|flv|mts|m2ts)$/i.test(manifest.source))
    throw Error('无法识别这个 LiveFlow 项目文件。');
  const folder=root+'/PR',io=window.cep.fs;
  const checked=new Set();
  function verify(p){
    if(!checked.has(p)&&io.stat(p).err)throw Error('工程缺少文件，请完整解压后再试。缺少 '+p);
    checked.add(p);
    return p;
  }
  const source=verify(folder+'/Media/'+manifest.source);
  for(const key of manifest.sequences)verify(folder+'/'+key+'.srt');
  for(const key of ['All',...manifest.sequences]){
    const xml=new DOMParser().parseFromString(file(folder+'/'+key+'.edit.xml'),'application/xml');
    if(xml.getElementsByTagName('parsererror').length||xml.documentElement.nodeName!=='xmeml'||xml.getElementsByTagName('sequence').length!==(key==='All'?manifest.sequences.length:1))
      throw Error('序列文件损坏 '+key);
    for(const url of Array.from(xml.getElementsByTagName('pathurl'))){
      const parent=url.parentNode;
      const name=parent.getElementsByTagName('name')[0]?.textContent||'';
      const original=parent.getAttribute('id')==='file-source';
      if(original?name!==manifest.source:!/^\d\d_[a-z]+\.png$/i.test(name))throw Error('工程媒体名称无效 '+name);
      const path=original?source:verify(folder+'/'+name);
      url.textContent='file://localhost/'+path.split('/').map((p,i)=>i?encodeURIComponent(p):p).join('/');
    }
    const data='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'+new XMLSerializer().serializeToString(xml.documentElement);
    if(io.writeFile(folder+'/'+key+'.linked.xml',data).err)throw Error('无法写入媒体路径，请将工程解压到可写目录。');
  }
  return folder;
}
