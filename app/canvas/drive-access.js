const {isIPv4} = require('node:net');

function privateAddress(ip) {
  return ip === '::1' || (isIPv4(ip) && /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip));
}

// Never use forwarded client addresses to grant access. Docker may expose
// a private gateway as the peer, so also check the browser-facing host.
function directDriveAccess(req) {
  if(process.env.LIVEFLOW_EDITION!=='cloud'||req.lanAccess)return false;
  const ip=(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
  if(!privateAddress(ip))return false;
  if(Object.keys(req.headers).some(key=>/^(?:forwarded$|x-forwarded-|x-real-ip$|cf-connecting-ip$|via$)/i.test(key)))return false;
  const configured=process.env.LIVEFLOW_DRIVE_LAN_ORIGIN?.trim();
  const host=req.get('host');
  if(!host || !['http','https'].includes(req.protocol))return false;
  const origin=req.protocol+'://'+host;
  if(configured){
    if(configured==='off'||configured.replace(/\/$/,'')!==origin)return false;
  }else{
    if(process.env.LIVEFLOW_TRUST_PROXY)return false;
    const match=/^(localhost|\[::1\]|[\d.]+)(?::\d{1,5})?$/.exec(host);
    if(!match || !(['localhost','[::1]'].includes(match[1]) || privateAddress(match[1])))return false;
  }
  if(req.get('origin')&&req.get('origin')!==origin)return false;
  if(['cross-site','same-site'].includes(req.get('sec-fetch-site')))return false;
  if(req.method==='GET'&&/^\/zip\/[a-f0-9-]{36}$/.test(req.path))return true;
  if(req.method==='POST'&&req.path.startsWith('/upload/')&&req.get('origin')===origin)return true;
  return req.get('X-LiveFlow-Drive')==='1'||req.get('sec-fetch-site')==='same-origin';
}
module.exports={directDriveAccess};
