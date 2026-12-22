/** Opt in only for the internal Docker endpoint. Never trust forwarded IPs. */
function directDriveAccess(req) {
  const origin=process.env.LIVEFLOW_DRIVE_LAN_ORIGIN;
  if(!origin||process.env.LIVEFLOW_EDITION!=='cloud'||req.lanAccess)return false;
  const ip=(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
  if(!/^10\.0\.0\.\d{1,3}$/.test(ip)&&ip!=='127.0.0.1'&&ip!=='::1')return false;
  if(req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['cf-connecting-ip'])return false;
  if(origin!==req.protocol+'://'+req.get('host'))return false;
  if(req.get('origin')&&req.get('origin')!==origin)return false;
  if(req.get('sec-fetch-site')==='cross-site')return false;
  if(req.method==='GET'&&/^\/zip\/[a-f0-9-]{36}$/.test(req.path))return true;
  if(req.method==='POST'&&req.path.startsWith('/upload/')&&req.get('origin')===origin)return true;
  return req.get('X-LiveFlow-Drive')==='1'||req.get('sec-fetch-site')==='same-origin';
}
module.exports={directDriveAccess};
