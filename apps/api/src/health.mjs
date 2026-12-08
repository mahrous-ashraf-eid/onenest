// Connection-only probes. No table, tenant, version or exception data returned.
export function databaseReadiness(pools,{timeoutMs=500,cacheMs=250}={}){
  if(!Array.isArray(pools)||pools.length!==3||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000||!Number.isSafeInteger(cacheMs)||cacheMs<0||cacheMs>1000)throw Error('invalid health probe configuration');
  let flight=null,cached=null,cachedAt=0;
  return async()=>{
    if(cached!==null&&Date.now()-cachedAt<cacheMs)return cached;
    if(flight)return flight.answer;
    let answer;const state={};flight=state;
    const work=Promise.all(pools.map(async pool=>{let client,failed=false;try{client=await pool.connect();await client.query({text:'select 1',query_timeout:timeoutMs});return true;}catch{failed=true;return false;}finally{client?.release(failed);}})).then(results=>results.every(Boolean)).catch(()=>false);
    const timeout=new Promise(resolve=>{state.timer=setTimeout(()=>resolve(false),timeoutMs);});
    answer=Promise.race([work,timeout]).then(ok=>{cached=ok;cachedAt=Date.now();return ok;});state.answer=answer;
    // Keep one flight until the actual work settles, even after a public timeout.
    // A stuck pool cannot create an unbounded queue of late acquisitions.
    work.finally(()=>{clearTimeout(state.timer);if(flight===state)flight=null;});
    return answer;
  };
}
export async function healthResponse(req,res,readiness,server){
  const path=new URL(req.url,'http://local').pathname;if(!['/health/live','/health/ready'].includes(path))return false;
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
  if(!['GET','HEAD'].includes(req.method)){res.setHeader('Allow','GET, HEAD');res.writeHead(405);res.end();return true;}
  let ok=path==='/health/live';if(!ok&&!server.healthDraining&&typeof readiness==='function'){try{ok=await readiness()===true;}catch{ok=false;}}
  // Recheck drain after awaiting the dependency probe.
  const ready=ok&&(path==='/health/live'||!server.healthDraining);
  res.writeHead(ready?200:503);res.end(req.method==='HEAD'?undefined:JSON.stringify({status:ready?'ok':'unavailable'}));return true;
}
