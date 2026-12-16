const crypto = require('crypto');
const {promisify} = require('util');
const scrypt = promisify(crypto.scrypt);
const options = {N:131072,r:8,p:1,maxmem:192*1024*1024};
const format = 'LiveFlow.config.v1';
const entry = 'LIVEFLOW_PROTECTED_SETTINGS_V1';

function seal(key, purpose, data) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(purpose));
  return Buffer.concat([iv,cipher.update(JSON.stringify(data),'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
function bytes(text) {
  if (typeof text !== 'string' || !text) throw new Error('配置数据无效');
  const value = Buffer.from(text,'base64');
  if (value.toString('base64') !== text) throw new Error('配置格式无效');
  return value;
}
function open(key,purpose,text) {
  const data=bytes(text);
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8'));
}
function invalid(message) {throw Object.assign(new Error(message),{status:400});}
async function transfer(password, data, decrypt=false) {
  if (typeof password!=='string' || password.trim().length<12 || password.length>128) invalid('配置口令须为 12 至 128 个字符');
  let key;
  try {
    const salt = decrypt ? bytes(data.salt) : crypto.randomBytes(16);
    if (salt.length!==16 || (decrypt && data.format!==format)) throw new Error();
    key=await scrypt(password,salt,32,options);
    if (decrypt) return open(key,format,data.ciphertext);
    return {format,salt:salt.toString('base64'),ciphertext:seal(key,format,data)};
  } catch {invalid('口令错误或配置包损坏，原配置未更改');}
  finally {key?.fill(0);}
}
function passwordHash(password,salt=crypto.randomBytes(16)) {
  return 'scrypt-v1:'+salt.toString('base64')+':'+crypto.scryptSync(password,salt,32,options).toString('base64');
}
function protectRepository(raw, key) {
  if (!Buffer.isBuffer(key) || key.length!==32) throw new Error('无法解锁本机配置');
  const paths = require('./local-paths');
  const write = values => {
    const secret = {...values};
    for (const key of paths.keys) delete secret[key];
    raw.setMany({...paths.pick(values),[entry]:seal(key,entry,secret)},{replace:true});
  };
  function read() {
    const record=raw.getAll();
    if (!Object.hasOwn(record,entry)) return record;
    try {
      const values=open(key,entry,record[entry]);
      const merged={...values,...paths.pick(record)};
      if (Object.keys(paths.pick(values)).length) write(merged);
      return merged;
    }
    catch {throw new Error('本机配置无法解密，请使用原 Windows 账户和原应用数据目录');}
  }
  const old=raw.getAll();
  if (Object.keys(old).length && !Object.hasOwn(old,entry)) write(old);
  const setMany = values => write({...read(),...values});
  return {getAll:read,setMany,set:(name,value)=>setMany({[name]:value}),protected:true};
}
module.exports={transfer,passwordHash,protectRepository,seal,open,entry};
