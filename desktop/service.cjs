// Run the backend outside the renderer and the desktop main process.
process.env.LIVEFLOW_EDITION = 'local';
process.parentPort.once('message', event => {
  if (event.data?.type !== 'startup' || !event.data.desktopToken) throw new Error('启动参数无效');
  const vaultKey = Buffer.from(event.data.key,'base64');
  const {desktopToken}=event.data;
  if (event.data.runtimeDir) process.env.LIVEFLOW_CUT_RUNTIME = event.data.runtimeDir;
  require('../app/product-server').startProductServer({port: 0,vaultKey,desktopToken,runtimeDir:event.data.runtimeDir}).then(({url,server}) => {
    process.parentPort.postMessage({type:'ready',url});
    process.parentPort.on('message',event=>{
      if (event.data?.type==='shutdown') server.close(()=>process.exit(0));
    });
  }).catch(error=>{process.parentPort.postMessage({type:'error',message:error.message});process.exit(1);});
});
