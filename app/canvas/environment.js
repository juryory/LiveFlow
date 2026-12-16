const path = require('path');
const {execFile} = require('child_process');
const {model} = require('./local-paths');

function run(executable,args,timeout=15000) {
  return new Promise(resolve=>{
    execFile(executable,args,{windowsHide:true,timeout,maxBuffer:128*1024,
      env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'}},
      (error,stdout)=>resolve(error?'':stdout.trim()));
  });
}
async function inspect(values,test=false) {
  const dir=values.WHISPER_MODEL_PATH || '';
  const ffmpeg=values.FFMPEG_PATH || 'ffmpeg';
  const probe=path.dirname(ffmpeg)==='.'?'ffprobe':path.join(path.dirname(ffmpeg),'ffprobe'+path.extname(ffmpeg));
  const script=path.resolve(__dirname,'../../script/canvas_asr.py');
  const valid=model(dir);
  const [json,encoder,reader]=await Promise.all([
    run(values.PYTHON_PATH || 'python',['-B',script,test && valid?'--test-model':'--diagnose',dir],test?180000:20000),
    run(ffmpeg,['-version']),run(probe,['-version'])
  ]);
  let info;
  try {info=JSON.parse(json);} catch {}
  const version=String(info?.python || '');
  const gpu=info?.gpu;
  return {
    python:/^\d+\.\d+\.\d+$/.test(version)?version:'',
    asr:info?.asr===true,
    model:valid?path.basename(dir):'',
    media:/^ffmpeg version/i.test(encoder) && /^ffprobe version/i.test(reader),
    gpu:typeof gpu?.name==='string'?gpu.name.slice(0,100):'',
    memory:Number(gpu?.memory)||0,
    cuda:info?.cuda===true,
    mode:typeof info?.mode==='string'?info.mode.slice(0,40):'',
    ...(test && {tested:valid && info?.tested===true})
  };
}
module.exports={inspect};
