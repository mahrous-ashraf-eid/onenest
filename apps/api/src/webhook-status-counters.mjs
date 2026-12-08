// Optional process-local fixed counters. No callback, sink, timers or event queue.
const collectors=new WeakMap();
const families=['meta','store'],outcomes=['1xx','2xx','3xx','4xx','5xx','aborted'];
export function webhookStatusCounters(){
 const counts=new Array(12).fill(0);
 const handle=Object.freeze({snapshot:()=>families.flatMap((family,f)=>outcomes.map((outcome,o)=>({family,outcome,count:counts[f*6+o]})))});
 collectors.set(handle,counts);return handle;
}
export function webhookStatusRecorder(handle){
 if(handle==null)return null;
 const counts=collectors.get(handle);if(!counts)throw Error('invalid-webhook-status-counters');
 // Only internal operations run on request events, never injected user code.
 return (family,res)=>{
  const f=families.indexOf(family);if(f<0)return;
  let settled=false;
  const record=o=>{if(settled)return;settled=true;res.removeListener('finish',finish);res.removeListener('close',close);const i=f*6+o;counts[i]=Math.min(Number.MAX_SAFE_INTEGER,counts[i]+1);};
  const finish=()=>record(res.statusCode>=100&&res.statusCode<600?Math.floor(res.statusCode/100)-1:5);
  const close=()=>record(5);
  res.once('finish',finish);res.once('close',close);
 };
}
