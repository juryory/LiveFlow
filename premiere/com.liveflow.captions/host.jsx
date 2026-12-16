var LiveFlowCaptions=(function(){
 function result(values){
  var parts=[];
  for(var i=0;i<values.length;i++)parts.push(encodeURIComponent(String(values[i])));
  return parts.join('|');
 }
 function run(action,path,id,offset){
  try{
   var p=app.project,s=p&&p.activeSequence,f,i,j,t,c,item,selected=[],sid=s?String(s.sequenceID):'';
   if(action==='file'){
    f=File.openDialog('选择已导出的对白音频','音频:*.wav;*.mp3;*.m4a;*.aac;*.flac;*.aif;*.aiff;*.ogg');
    return result(['ok',f?f.fsName:'',sid,0,'',0,s?s.name:'']);
   }
   if(!s)throw Error('请打开目标序列');
   if(action==='selected'){
    for(i=0;i<s.audioTracks.numTracks;i++){
     t=s.audioTracks[i];
     for(j=0;j<t.clips.numItems;j++){
      c=t.clips[j];if(c.isSelected())selected.push(c);
     }
    }
    if(selected.length!==1)throw Error('请在时间轴选中一个原速音频片段。多段精剪请先导出对白 WAV。');
    c=selected[0];
    if((c.getSpeed&&Math.abs(c.getSpeed()-1)>0.0001)||(c.isSpeedReversed&&c.isSpeedReversed()))throw Error('变速片段请先导出对白 WAV');
    path=c.projectItem.getMediaPath();
    if(!path)throw Error('嵌套序列请先导出对白 WAV');
    return result(['ok',path,sid,c.inPoint.seconds,c.outPoint.seconds,c.start.seconds,s.name]);
   }
   if(action==='write'){
    if(sid!==decodeURIComponent(id))throw Error('当前序列已切换，请返回识别时的序列。');
    f=new File(decodeURIComponent(path));
    if(!f.exists||!/[.]srt$/i.test(f.name))throw Error('找不到字幕文件');
    if(!p.importFiles([f.fsName],true,p.rootItem,false))throw Error('字幕导入失败');
    for(i=p.rootItem.children.numItems-1;i>=0;i--){
     item=p.rootItem.children[i];
     if(item.getMediaPath&&String(item.getMediaPath()).replace(/\\/g,'/').toLowerCase()===f.fsName.replace(/\\/g,'/').toLowerCase()){
      if(!s.createCaptionTrack(item,Number(offset)))throw Error('字幕已导入，请手动放到序列上');
      return result(['ok']);
     }
    }
    throw Error('字幕文件已保存，请从项目面板手动添加');
   }
   throw Error('不支持此操作');
  }catch(e){return result(['error',e.message||e.toString()]);}
 }
 return {run:run};
}());
