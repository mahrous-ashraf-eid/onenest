import {test} from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import {EventEmitter} from 'node:events';import {createApp} from '../src/server.mjs';import {webhookStatusCounters,webhookStatusRecorder} from '../src/webhook-status-counters.mjs';
const marker='SYNTHETIC_PRIVATE_MARKER_444';
const wait=()=>new Promise(r=>setTimeout(r,10));
function send(server,path,{body=Buffer.from('{}'),method='POST'}={}){return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path,method,headers:{'x-hub-signature-256':marker,'x-store-signature-256':marker,'authorization':'Bearer '+marker,'cookie':marker}},res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end(body);});}
async function scene(run,enabled=true){let result={processed:1};const counters=webhookStatusCounters(),repo={userByToken:async()=>null,metaWebhookInbound:async()=>{if(result instanceof Error)throw result;return result;},storeWebhookInbound:async()=>{if(result instanceof Error)throw result;return result;},metaWebhookVerify:async()=>result};const server=createApp(repo,{rateLimitMax:1000,...(enabled?{webhookCounters:counters}:{})});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{await run({server,counters,set:v=>result=v,repo});}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}}
test('optional HTTP counters preserve success/failure status and contain only fixed labels/counts',()=>scene(async({server,counters,set})=>{
 const expected=[];
 for(const family of ['meta','store']) {
  for(const code of [200,400,401,403,404,429,500]) {
   set(code===200?{processed:1}:{error:code,message:marker});const r=await send(server,'/webhooks/'+family+'/'+marker+'?hub.verify_token='+marker,{body:Buffer.from(JSON.stringify({private:marker}))});assert.equal(r.status,code);expected.push([family,code]);
  }
  set(new Error(marker));assert.equal((await send(server,'/webhooks/'+family+'/chn_fixture')).status,500);expected.push([family,500]);
  assert.equal((await send(server,'/webhooks/'+family+'/chn_fixture',{body:Buffer.from([0xed,0xa0,0x80])})).status,400);expected.push([family,400]);
  assert.equal((await send(server,'/webhooks/'+family+'/chn_fixture',{body:Buffer.alloc(102401)})).status,413);expected.push([family,413]);
 }
 for(const family of ['meta','store'])for(const [outcome,count] of [['2xx',1],['4xx',7],['5xx',2],['aborted',0]])assert.equal(counters.snapshot().find(x=>x.family===family&&x.outcome===outcome).count,count);
 const snapshot=counters.snapshot();assert.equal(snapshot.length,12);assert.ok(snapshot.every(x=>Object.keys(x).join(',')==='family,outcome,count'));assert.ok(!JSON.stringify(snapshot).includes(marker));snapshot[0].count=999;assert.notEqual(counters.snapshot()[0].count,999);
}));
test('abort counts once, completed finish is not recounted as abort',()=>scene(async({server,counters,repo})=>{
 let entered,release;const started=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
 repo.metaWebhookInbound=async()=>{entered();await hold;return{processed:1};};
 const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/webhooks/meta/'+marker+'?hub.verify_token='+marker,method:'POST'},()=>{});req.on('error',()=>{});req.end('{}');await started;req.destroy();
 for(let i=0;i<50&&counters.snapshot().find(x=>x.family==='meta'&&x.outcome==='aborted').count===0;i++)await wait();
 assert.equal(counters.snapshot().find(x=>x.family==='meta'&&x.outcome==='aborted').count,1);release();await wait();assert.equal(counters.snapshot().reduce((n,x)=>n+x.count,0),1);
}));
test('no injection leaves counters empty and unrelated/subtree-neighbour requests uncounted',()=>scene(async({server,counters,set})=>{
 set({processed:1});assert.equal((await send(server,'/webhooks/meta/fixture')).status,200);assert.equal(counters.snapshot().reduce((n,x)=>n+x.count,0),0);
},false));
test('exact application routes only, no public metrics endpoint or callback invocation',()=>scene(async({server,counters})=>{
 for(const path of ['/health/live','/webhooks/metadata/fixture','/webhooks/meta/a/extra','/webhooks/meta','/metrics'])await send(server,path,{method:'GET'});
 assert.equal(counters.snapshot().reduce((n,x)=>n+x.count,0),0);
 assert.throws(()=>createApp({}, {webhookCounters:{snapshot:()=>{throw Error(marker);}}}),/invalid-webhook-status-counters/);
}));
test('fixed state stays bounded; finish/close remove listeners, arbitrary observer code cannot be injected',()=>{
 const counters=webhookStatusCounters(),record=webhookStatusRecorder(counters);assert.equal(webhookStatusRecorder(null),null);assert.throws(()=>webhookStatusRecorder(()=>{throw Error(marker);}));
 for(let i=0;i<1000;i++){const res=new EventEmitter();res.statusCode=200;record('meta',res);res.emit('finish');res.emit('close');assert.equal(res.listenerCount('finish')+res.listenerCount('close'),0);}
 assert.equal(counters.snapshot().length,12);assert.equal(counters.snapshot().find(x=>x.family==='meta'&&x.outcome==='2xx').count,1000);assert.equal(counters.snapshot().reduce((n,x)=>n+x.count,0),1000);
});

test('aborted incoming body counts aborted without leaking partial body/query',()=>scene(async({server,counters})=>{
 const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/webhooks/store/fixture?token='+marker,method:'POST',headers:{'content-length':1000}},()=>{});req.on('error',()=>{});req.write(marker);await wait();req.destroy();
 for(let i=0;i<50&&counters.snapshot().find(x=>x.family==='store'&&x.outcome==='aborted').count===0;i++)await wait();
 assert.equal(counters.snapshot().find(x=>x.family==='store'&&x.outcome==='aborted').count,1);assert.ok(!JSON.stringify(counters.snapshot()).includes(marker));
}));
