const fs = require('fs');
const path = require('path');

const keys = ['PYTHON_PATH','WHISPER_MODEL_PATH','FFMPEG_PATH','PYANNOTE_MODEL_PATH',
  'CHROME_PATH','YTDLP_PATH','RNNOISE_MODEL_PATH','DEEPFILTER_BIN'];
const pick = values => Object.fromEntries(Object.entries(values).filter(([key])=>keys.includes(key)));
function file(name) {
  try { return fs.statSync(name).size > 0 && fs.statSync(name).isFile(); }
  catch { return false; }
}
const model = dir => !!dir && ['model.bin','config.json','tokenizer.json'].every(name=>file(path.join(dir,name)));
function bundled(dir) {
  if (!dir) return {};
  const python = path.join(dir,'python','python.exe');
  const whisper = path.join(dir,'whisper-large-v2');
  const ffmpeg = path.join(dir,'ffmpeg.exe');
  return {
    ...(file(python) && {PYTHON_PATH:python}),
    ...(model(whisper) && {WHISPER_MODEL_PATH:whisper}),
    ...(file(ffmpeg) && file(path.join(dir,'ffprobe.exe')) && {FFMPEG_PATH:ffmpeg})
  };
}
function missing(settings,dir) {
  const defaults = bundled(dir);
  return Object.fromEntries(Object.entries(defaults).filter(([key])=>{
    const current=settings[key];
    if (key==='WHISPER_MODEL_PATH') return !model(current) || path.resolve(current)===path.resolve(dir,'whisper-base');
    return !current || /^(python3?|ffmpeg)(\.exe)?$/i.test(current) || (path.isAbsolute(current) && !file(current));
  }));
}
module.exports={keys,pick,bundled,missing,model};
