const {pathToFileURL}=require('node:url');
const path=require('node:path');
const fs=require('node:fs');
const esc=s=>String(s).replace(/[\x00-\x1f]/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
async function exportPicks(file,picks){
 if(!Array.isArray(picks)||!picks.length||picks.length>100)throw Error('请勾选 1 至 100 条');
 const sibling=path.join(path.dirname(require('../../config').tools.ffmpegPath||'ffmpeg'),'ffprobe.exe');
 const probe=fs.existsSync(sibling)?sibling:'ffprobe';
 const {stdout}=await require('util').promisify(require('child_process').execFile)(probe,['-v','error','-show_streams','-show_format','-of','json',file],{windowsHide:true,timeout:30000});
 const {streams,format}=JSON.parse(stdout),v=streams.find(s=>s.codec_type==='video'),a=streams.find(s=>s.codec_type==='audio');
 if(!v||!a||a.channels!==2)throw Error('目前只支持带双声道原声的视频');
 const [n,d]=v.r_frame_rate.split('/').map(Number),fps=n/d,base=Math.round(fps),frames=Math.round(format.duration*fps);
 if(!frames||!base||!(fps===base||Math.abs(fps-base*1000/1001)<.0001))throw Error('不支持此素材帧率');
 const rate='<rate><timebase>'+base+'</timebase><ntsc>'+(base===fps?'FALSE':'TRUE')+'</ntsc></rate>';
 const video='<samplecharacteristics>'+rate+'<width>'+v.width+'</width><height>'+v.height+'</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>';
 const audio='<samplecharacteristics><depth>16</depth><samplerate>'+Number(a.sample_rate)+'</samplerate></samplecharacteristics>';
 const name=esc(path.basename(file));
 const media='<file id="media"><name>'+name+'</name><pathurl>'+esc(pathToFileURL(file).href.replace('file:///','file://localhost/'))+'</pathurl>'+rate+'<duration>'+frames+'</duration><media><video>'+video+'</video><audio>'+audio+'<channelcount>2</channelcount></audio></media></file>';
 const sequences=picks.map(({title,start,end},i)=>{
  const first=Math.round(start*fps),last=Math.round(end*fps),length=last-first;
  if(!Number.isFinite(start)||!Number.isFinite(end)||first<0||last>frames||length<1)throw Error('请检查第 '+(i+1)+' 条的入点和出点');
  const ids=[0,1,2].map(j=>'clip-'+i+'-'+j);
  const links=ids.map((id,j)=>'<link><linkclipref>'+id+'</linkclipref><mediatype>'+(j?'audio':'video')+'</mediatype><trackindex>'+(j||1)+'</trackindex><clipindex>1</clipindex></link>').join('');
  function clip(j){
   return '<clipitem id="'+ids[j]+'"'+(j?' premiereChannelType="stereo"':'')+'><masterclipid>master-1</masterclipid><name>'+name+'</name><enabled>TRUE</enabled><duration>'+frames+'</duration>'+rate+'<start>0</start><end>'+length+'</end><in>'+first+'</in><out>'+last+'</out>'+(i||j?'<file id="media"/>':media)+(j?'<sourcetrack><mediatype>audio</mediatype><trackindex>'+j+'</trackindex></sourcetrack>':'')+links+'</clipitem>';
  }
  return '<sequence explodedTracks="true" id="seq-'+i+'"><name>'+String(i+1).padStart(2,'0')+' '+esc(title)+'</name><duration>'+length+'</duration>'+rate+'<media><video><format>'+video+'</format><track>'+clip(0)+'</track></video><audio><numOutputChannels>2</numOutputChannels><format>'+audio+'</format>'+[1,2].map(j=>'<track premiereTrackType="Stereo" currentExplodedTrackIndex="'+(j-1)+'" totalExplodedTrackCount="2">'+clip(j)+'</track>').join('')+'</audio></media></sequence>';
 });
 return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4"><project><name>LiveFlow</name><children>'+sequences.join('')+'</children></project></xmeml>';
}
module.exports={exportPicks};
