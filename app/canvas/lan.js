const express = require('express');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

function interfaces() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, entries]) =>
    entries.filter(i => !i.internal && i.family === 'IPv4' &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
      .map(({address,netmask}) => ({name,address,netmask})));
}
function sameNetwork(ip, local, mask) {
  const parts = ip.split('.');
  return parts.length === 4 && mask.split('.').every((m,i) => (parts[i]&m) === (local.split('.')[i]&m));
}
function login(invalid) {
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LiveFlow 局域网登录</title><style>body{background:#171719;color:#eee;font:15px system-ui;display:grid;place-items:center;min-height:90vh}form{background:#242428;border:1px solid #404045;border-radius:18px;padding:32px;width:min(340px,75vw)}p{color:#bbb}input,button{font:inherit;border-radius:8px;padding:12px;width:100%;box-sizing:border-box;border:1px solid #555;background:#19191c;color:white;margin-top:14px}button{background:#a70716;cursor:pointer;border:0}</style>
  <form method="post" action="/login"><h2>LiveFlow · 局域网访问</h2><p>${invalid?'访问码无效，请向主机确认。':'请使用主机「系统设置 → 局域网访问」中的访问码。'}</p>
  <input name="code" type="password" placeholder="访问码" autofocus autocomplete="off" required><button>进入工作台</button></form></html>`;
}
function createLan(canvas, list=interfaces) {
  let active, starting=false;
  const status = () => ({interfaces:list(), enabled:!!active, url:active?.url, code:active?.code});
  function stop() {
    if (!active) return;
    const {server}=active;
    active=null;
    server.close();
    server.closeAllConnections();
  }
  async function start(address,port) {
    if (active || starting) throw Error('共享已开启或正在启动');
    const card=list().find(i=>i.address===address);
    if (!card || !Number.isInteger(port) || port<1024 || port>65535) throw Error('请选择本机网卡并填写 1024 到 65535 之间的端口');
    const app=express();
    const host=address+':'+port;
    const code=crypto.randomBytes(9).toString('base64url');
    const sessions=new Map(), failures=new Map();
    const cookie='lf_lan_'+port;
    const server=http.createServer(app);
    app.disable('x-powered-by');
    app.use((req,res,next)=>{
      res.set({'Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff'});
      if (active?.server!==server || req.get('host')!==host || !sameNetwork(req.socket.remoteAddress,address,card.netmask)) return res.sendStatus(403);
      if (!['GET','HEAD'].includes(req.method) && req.get('origin')!=='http://'+host) return res.sendStatus(403);
      next();
    });
    app.post('/login',express.urlencoded({extended:false,limit:'1kb'}),(req,res)=>{
      const ip=req.socket.remoteAddress, now=Date.now();
      const recent=(failures.get(ip)||[]).filter(t=>now-t<60000);
      if(recent.length>=6) return res.status(429).send('尝试过于频繁，请一分钟后重试');
      if(req.body?.code!==code){
        failures.set(ip,[...recent,now]);
        return res.status(401).send(login(true));
      }
      failures.delete(ip);
      for(const [key,s] of sessions) if(s.until<=now) sessions.delete(key);
      const token=crypto.randomBytes(32).toString('hex');
      sessions.set(token,{ip,until:now+43200000});
      res.cookie(cookie,token,{httpOnly:true,sameSite:'strict',maxAge:43200000});
      res.redirect(303,'/canvas/');
    });
    app.use((req,res,next)=>{
      const token=(req.get('cookie')||'').split(/;\s*/).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
      const session=sessions.get(token);
      if(!session || session.ip!==req.socket.remoteAddress || session.until<=Date.now()){
        if(req.method==='GET' && ['/', '/canvas','/canvas/'].includes(req.path)) return res.send(login(false));
        return res.status(401).json({error:'局域网登录已失效，请刷新页面重新登录'});
      }
      if(req.path==='/logout' && req.method==='POST'){
        sessions.delete(token);
        res.clearCookie(cookie);
        return res.redirect(303,'/');
      }
      req.lanAccess=true;
      next();
    });
    app.get('/',(req,res)=>res.redirect('/canvas/'));
    app.use('/canvas',express.static(path.join(__dirname,'../../web/dist'),{cacheControl:false}));
    app.use('/api/canvas',(req,res,next)=>{
      if(!/^\/(catalog|projects|templates)(\/|$)/.test(req.path)) return res.status(403).json({error:'此功能仅限主机使用'});
      next();
    },express.json({limit:'3mb'}),canvas);
    starting=true;
    try {
      await new Promise((resolve,reject)=>{ server.once('error',reject); server.listen(port,address,resolve); });
      active={server,url:'http://'+host+'/canvas/',code};
    } finally { starting=false; }
  }
  const router=express.Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
       !['127.0.0.1','localhost','[::1]'].includes(req.hostname) ||
       (req.method!=='GET' && req.get('origin')!=='http://'+req.get('host'))) return res.sendStatus(403);
    next();
  });
  router.get('/',(req,res)=>res.json(status()));
  router.post('/',async(req,res)=>{
    try{
      if(req.body?.enabled===true) await start(req.body.address,req.body.port);
      else if(req.body?.enabled===false) stop();
      else throw Error('无效的共享操作');
      res.json(status());
    }catch(e){res.status(400).json({error:e.code?'无法监听该地址，请检查网卡或更换端口':e.message});}
  });
  return {router,stop,start,status};
}
module.exports={createLan,sameNetwork};
