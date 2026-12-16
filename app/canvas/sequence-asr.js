const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const run=require('node:util').promisify(require('node:child_process').execFile);
let busy=false;
async function recognizeSequence(file,spans,provider){
 if(!['local','tencent'].includes(provider)||!Array.isArray(spans)||!spans.length||spans.length>250||
 spans.some((s,i)=>!Array.isArray(s)||s.length!==2||!s.every(Number.isFinite)||s[0]<0||s[1]<=s[0]||s[1]>86400||(i&&s[0]<spans[i-1][1]))||
 spans.reduce((n,[a,b])=>n+b-a,0)>1800)throw Error('序列无效或超过 30 分钟 / 250 段');
 if(busy)throw Error('已有序列正在识别，请稍后重试');
 const asr=require('./universal-asr'),parameters={provider,diarization:'no'};
 asr.preflightAsr(parameters);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lf-seq-'));
 busy=true;
 try{
  const wav=path.join(dir,'sequence.wav'),ff=require('../../config').tools.ffmpegPath||'ffmpeg';
  const opts={cwd:dir,windowsHide:true,timeout:180000};
  for(const [i,[a,b]] of spans.entries()){
   await run(ff,['-nostdin','-v','error','-ss',String(a),'-i',file,'-t',String(b-a),'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',i+'.wav'],opts);
  }
  fs.writeFileSync(path.join(dir,'list.txt'),spans.map((_,i)=>'file '+i+'.wav').join('\n'));
  await run(ff,['-nostdin','-v','error','-f','concat','-i','list.txt','-c','copy',wav],opts);
  const {outputs}=await asr.executeAsr({input:{path:wav},workDir:path.join(dir,'out'),taskId:require('node:crypto').randomUUID(),parameters});
  return JSON.parse(fs.readFileSync(outputs[2].path,'utf8')).segments;
 }finally{busy=false;fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={recognizeSequence};
