// HTTP lifecycle only. Does not authorize background jobs or external effects.
export function gracefulStop(server, closeResources, { timeoutMs = 30000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) throw new Error('invalid shutdown timeout');
  let stopping;
  return () => stopping ||= new Promise((resolve) => {
    server.healthDraining=true;
    let forced = false;
    const sockets = new Set();
    const track = socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); };
    // Existing connections are covered by closeAllConnections; this set covers
    // the narrow accept/close race on Node versions that support the runtime.
    server.on('connection', track);
    const drainIdle=(req,res)=>{res.shouldKeepAlive=false;res.once('finish',()=>setImmediate(()=>server.closeIdleConnections()));};
    server.on('request',drainIdle);
    const idleSweep=setInterval(()=>server.closeIdleConnections(),25);
    const timer = setTimeout(() => { forced = true; server.closeAllConnections(); for (const socket of sockets) socket.destroy(); }, timeoutMs);
    server.close(async (error) => {
      clearTimeout(timer);clearInterval(idleSweep);server.off('connection', track);server.off('request',drainIdle);
      try { await closeResources();resolve({ forced, failed: !!error }); }
      catch { resolve({ forced, failed: true }); }
    });
    server.closeIdleConnections();
  });
}

export function installShutdownSignals(server,closeResources,{timeoutMs=30000,resourceGraceMs=5000}={}){
  if(!Number.isSafeInteger(resourceGraceMs)||resourceGraceMs<1||resourceGraceMs>30000)throw new Error('invalid resource shutdown grace');
  const stop=gracefulStop(server,closeResources,{timeoutMs});let stopping=false;
  const handler=async()=>{if(stopping)return;stopping=true;
    // Pools may also hang. A final process deadline is independent of the HTTP
    // callback, and yields failure rather than advertising a clean shutdown.
    const watchdog=setTimeout(()=>process.exit(1),timeoutMs+resourceGraceMs);
    const outcome=await stop();clearTimeout(watchdog);process.exit(outcome.forced||outcome.failed?1:0);
  };
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,handler);
  return()=>{for(const signal of ['SIGINT','SIGTERM'])process.off(signal,handler);};
}
