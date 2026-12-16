const {settingsStore} = require('../../config/settingsStore');
const crypto = require('crypto');
const vault = require('./local-vault');

function policy() {
  const raw=settingsStore.get('LIVEFLOW_POLICY','');
  return raw ? JSON.parse(raw) : null;
}
function expired(p=policy()) {
  return !!p?.until && Date.now()>=Date.parse(p.until+'T23:59:59.999+08:00');
}
function requireActive() {
  if (expired()) throw Object.assign(new Error('服务配置已过期，请联系管理员更新'),{status:403});
}
function localKey() {
  return Buffer.from(settingsStore.get('LIVEFLOW_LOCAL_KEY',''),'base64');
}
function alias(pair) {
  return 'model-'+crypto.createHmac('sha256',localKey()).update(JSON.stringify(pair)).digest('hex').slice(0,24);
}
function status() {
  const p=policy();
  if (!p) return null;
  const settings=settingsStore.getAll();
  const models=JSON.parse(settings.MODEL_SOURCES_JSON || '[]').flatMap(source=>source.models);
  return {expired:expired(p),until:p.until,manageCos:p.manageCos,
    cos:Boolean(settings.COS_BUCKET && settings.TENCENT_SECRET_KEY && settings.TENCENT_SECRET_ID),
    text:models.some(m=>m.capabilities.includes('text')),image:models.some(m=>m.capabilities.includes('image'))};
}
function redact(value) {
  if (typeof value!=='string' || !policy()) return value;
  const settings=settingsStore.getAll();
  const secrets=['TENCENT_SECRET_ID','TENCENT_SECRET_KEY','ALIYUN_ASR_API_KEY','COS_BUCKET','COS_OUTPUT_PREFIX','ALIYUN_ASR_BASE_URL','ALIYUN_ASR_MODEL'].map(k=>settings[k]);
  for (const source of JSON.parse(settings.MODEL_SOURCES_JSON || '[]')) {
    secrets.push(source.apiKey,source.baseUrl,source.advanced?.proxyUrl,source.name,source.id,...source.models.flatMap(m=>[m.id,m.label]));
  }
  let result=value.replace(/https?:\/\/[^\s"'<>]+/gi,'[服务地址]');
  for (const token of secrets.filter(v=>typeof v==='string' && v.length>=4).sort((a,b)=>b.length-a.length)) {
    result=result.split(token).join('[已隐藏]');
  }
  return result;
}
function publicData(key,value) {
  if (key==='cos' && value && typeof value==='object') {
    return {status:value.status,progress:value.progress,completedAt:value.completedAt,error:value.error?'云端操作失败，请联系管理员':undefined};
  }
  if (key==='model' && typeof value==='string' && value.startsWith('[')) {
    try {return alias(JSON.parse(value));} catch {return '';}
  }
  return ['message','error','detail','stage','deletionWarning'].includes(key) ? redact(value) : value;
}
function saveField(key,value) {
  if (key==='cos' && value && typeof value==='object' && policy()) return {protectedCos:vault.seal(localKey(),'cos',value)};
  return ['message','error','detail'].includes(key) ? redact(value) : value;
}
function loadField(key,value) {
  if (key==='cos' && value?.protectedCos) return vault.open(localKey(),'cos',value.protectedCos);
  return value;
}
module.exports={policy,status,expired,requireActive,alias,redact,publicData,saveField,loadField};
