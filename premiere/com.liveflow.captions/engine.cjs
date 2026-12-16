'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const runtime=path.join(process.env.LOCALAPPDATA,'Programs','LiveFlow','resources','runtime');
const python=path.join(runtime,'python','python.exe');
function worker(wav,device,note,signal){
 return new Promise((resolve,reject)=>{
  const child=cp.spawn(python,['-u',path.join(__dirname,'canvas_asr.py')],{windowsHide:true,cwd:runtime,env:{...process.env,PYTHONIOENCODING:'utf-8',HF_HUB_OFFLINE:'1'}});
  signal.stop=()=>child.kill();
  let message='',segments,buffer='';
  child.on('error',reject);child.stdin.on('error',()=>{});
  child.stdout.setEncoding('utf8');child.stdout.on('data',part=>{
   const lines=(buffer+part).split('\n');buffer=lines.pop();
   for(const line of lines){
    try{
     const x=JSON.parse(line);
     if(x.type==='result')segments=x.segments;
     if(x.type==='error')message=x.message;
     if(x.type==='progress')note((x.detail||'识别中')+(x.percent==null?'':' '+x.percent+'%'));
    }catch{message='无法读取本地识别结果'}
   }
  });
  child.stderr.resume();
  child.on('close',code=>code===0&&segments?.length?resolve(segments):reject(Error(message||'本地识别未返回语音，请检查音频或模型')));
  child.stdin.end(JSON.stringify({modelPath:path.join(runtime,'whisper-large-v2'),audioPath:wav,device,computeType:device==='cpu'?'int8':'default',language:'zh',wordTimes:true,simplified:true}));
 });
}
async function recognize(source,note,signal){
 if(!fs.existsSync(python))throw Error('未找到当前用户的 LiveFlow Large-v2 整合环境');
 if(!fs.existsSync(source.file))throw Error('音频素材离线');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lf-captions-')),wav=path.join(dir,'mono.wav');
 try{
  note('正在提取选中范围的原声…');
  const args=['-nostdin','-v','error','-ss',String(source.start),'-i',source.file];
  if(source.end!=null)args.push('-t',String(source.end-source.start));
  args.push('-map','0:a:0','-vn','-ar','16000','-ac','1','-c:a','pcm_s16le',wav);
  await new Promise((resolve,reject)=>{
   const proc=cp.execFile(path.join(runtime,'ffmpeg.exe'),args,{windowsHide:true},err=>err?reject(Error('无法提取音频，请检查素材或选择独立 WAV')):resolve());
   signal.stop=()=>proc.kill();
  });
  if(fs.statSync(wav).size>230500000)throw Error('音频超过 2 小时，请缩短选区');
  let segments;
  try{segments=await worker(wav,'auto',note,signal)}
  catch(err){
   if(signal.cancel||!/gpu|cuda|cublas|cudnn|显存/i.test(err.message))throw err;
   note('切换到 CPU 识别');segments=await worker(wav,'cpu',note,signal);
  }
  return {segments,bytes:fs.readFileSync(wav)};
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
function save(source,srt,document){
 const root=source.file.slice(0,-path.extname(source.file).length);
 for(let n=1;n<=999;n++){
  const base=root+(n===1?'':'.v'+n),file=base+'.srt',json=base+'.json';
  if(fs.existsSync(file)||fs.existsSync(json))continue;
  fs.writeFileSync(json,JSON.stringify({version:1,source,...document},null,2),{flag:'wx'});
  try{fs.writeFileSync(file,'\ufeff'+srt,{flag:'wx'})}catch(error){fs.unlinkSync(json);throw error}
  return file;
 }
 throw Error('同名字幕版本过多');
}
module.exports={recognize,save};
