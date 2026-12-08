import{fixtureDatabaseDir}from'./fixture-database.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5458';
process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
const {createApp}=await import('../src/server.mjs');
const {ShopperSandbox,MockStoreAdapter,MockMessageAdapter}=await import('../src/shopper-sandbox.mjs');
let pools,server,base,svc,repo,n=0;
const post = (url,body,token) => fetch(url,{method:'POST',headers:{'content-type':'application/json',connection:'close',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
before(async()=>{
  pools=await bootDb({fresh:true,owner:true}); repo=new Repo(pools); svc=new ShopperSandbox(pools.appPool);
  server=createApp(repo,{shopperSandbox:svc,rateLimitMax:1000});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await pools.stop();});
async function fixture(stock=5){
 const s=await (await post(base+'/api/signup',{email:`sandbox${++n}@example.test`,password:'test-only-password',businessName:'محاكاة متجر'})).json();
 const call=(a,b={})=>post(`${base}/api/tenants/${s.tenantId}/sandbox/shopper/${a}`,b,s.token);
 const body={shopperId:'mock-shopper-A',requestKey:'request-A',productId:'shirt',qty:2,deliveryAddress:'عنوان وهمي للاختبار فقط',customerName:'عميل تجريبي',customerPhone:'01012345678',paymentMethod:'cash'};
 await call('catalog',{id:'shirt',title:'تيشيرت تجريبي',unitPriceMinor:35000,shippingMinor:7000,stock});
 const sig=await repo.issueTenantContext(s.token,s.tenantId);
 const sh=tokenHash(s.token);
 return {...s,call,body,sig,sh};
}
const quote=async f=>(await f.call('quote',f.body)).json();
const conf=(q,over={})=>({shopperId:q.order.shopperId,orderId:q.order.id,confirmationToken:q.confirmationToken,summaryHash:q.order.consent.summaryHash,consentVersion:q.order.consent.version,expectedTotalMinor:q.order.totalMinor,confirm:true,...over});
const db=(f,fn)=>withCtx(pools.appPool,{tenantId:f.tenantId,tenantSig:f.sig,userId:f.userId,sessionHash:f.sh},fn);
const stock=async f=>(await db(f,c=>c.query('select stock from sf_catalog where tenant_id=$1',[f.tenantId]))).rows[0].stock;
const rows=async(f,t)=>(await db(f,c=>c.query(`select count(*)::int as n from ${t} where tenant_id=$1`,[f.tenantId]))).rows[0].n;
const due=async f=>db(f,c=>c.query('update sf_outbox set next_attempt_at=now() where tenant_id=$1',[f.tenantId]));
async function rejection(p,code){await assert.rejects(p,e=>e.code===code);}

test('HTTP shopper loop: server total, explicit confirmation, merchant and shopper mock inboxes',async()=>{
 const f=await fixture(),q=await quote(f);
 assert.equal(q.order.totalMinor,77000);assert.equal(q.inventoryReserved,false);assert.equal(await stock(f),5);
 assert.equal(await rows(f,'sf_outbox'),0);
 const confirmed=await (await f.call('confirm',conf(q))).json();
 assert.equal(confirmed.order.status,'confirmed');assert.equal(confirmed.notificationState,'pending');
 assert.equal(await stock(f),3);assert.equal(await rows(f,'sf_outbox'),2);
 const sent=await(await f.call('dispatch')).json();assert.equal(sent.results.length,2);
 assert.equal(await rows(f,'sf_message_sink'),2);
 const st=await(await f.call('status',{orderId:q.order.id,shopperId:f.body.shopperId})).json();
 assert.deepEqual(st.notifications.map(x=>x.status),['sent','sent']);
 assert.equal('confirmationToken' in st,false);assert.equal('confirmation_token' in st.order,false);
 assert.equal(await rows(f,'orders'),0,'sandbox does not create real merchant orders');
});
test('Repeated and concurrent quote keys create one summary; changed payload conflicts',async()=>{
 const f=await fixture();const replies=await Promise.all(Array.from({length:8},()=>f.call('quote',f.body).then(r=>r.json())));
 assert.equal(new Set(replies.map(x=>x.order.id)).size,1);assert.equal(replies.filter(x=>x.confirmationToken).length,1,'raw proof is issued once only');
 assert.equal((await f.call('quote',{...f.body,qty:1})).status,409);assert.equal(await rows(f,'sf_orders'),1);
});
test('Confirmation replay is idempotent under concurrency and after service recreation',async()=>{
 const f=await fixture(),q=await quote(f);
 const replies=await Promise.all(Array.from({length:8},()=>f.call('confirm',conf(q)).then(r=>r.json())));
 assert.equal(replies.filter(x=>!x.replayed).length,1);assert.equal(await stock(f),3);assert.equal(await rows(f,'sf_outbox'),2);
 const fresh=new ShopperSandbox(pools.appPool);
 assert.equal((await fresh.confirm(f.tenantId,conf(q),{actorId:f.userId,tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).replayed,true);
 assert.equal(await stock(f),3);
});
test('No explicit true, wrong shopper, wrong token and mismatched total never reserve stock',async()=>{
 const f=await fixture(),q=await quote(f);
 for(const [over,code] of [[{confirm:undefined},400],[{confirm:'yes'},400],[{summaryHash:'wrong'},409],[{consentVersion:'wrong'},409],[{shopperId:'other'},404],[{confirmationToken:'wrong'},403],[{expectedTotalMinor:1},409]])
  assert.equal((await f.call('confirm',conf(q,over))).status,code);
 assert.equal(await stock(f),5);assert.equal(await rows(f,'sf_outbox'),0);
});
test('Expired summary cannot confirm; new key needs a fresh explicit confirmation',async()=>{
 const f=await fixture(),q=await quote(f);
 await db(f,c=>c.query("update sf_orders set expires_at=now()-interval '1 second' where tenant_id=$1",[f.tenantId]));
 const r=await f.call('confirm',conf(q));assert.equal(r.status,409);assert.equal((await r.json()).code,'summary_expired');
 assert.equal(await stock(f),5);assert.equal(await rows(f,'sf_outbox'),0);
 const next=await(await f.call('quote',{...f.body,requestKey:'fresh'})).json();
 assert.notEqual(next.order.id,q.order.id);assert.equal((await f.call('confirm',conf(next))).status,200);
});
test('Price, shipping or stock correction invalidates old quote rather than silently changing total',async()=>{
 const f=await fixture(),q=await quote(f);
 await f.call('catalog',{id:'shirt',title:'تيشيرت',unitPriceMinor:40000,shippingMinor:8000,stock:5,expectedVersion:1,expectedStock:5});
 const r=await f.call('confirm',conf(q));assert.equal(r.status,409);assert.equal((await r.json()).code,'summary_changed');
 assert.equal(await stock(f),5);assert.equal(await rows(f,'sf_outbox'),0);
});
test('Different shoppers racing last stock get one success, no negative stock',async()=>{
 const f=await fixture(2),q1=await quote(f),q2=await(await f.call('quote',{...f.body,shopperId:'mock-shopper-B'})).json();
 const rr=await Promise.all([f.call('confirm',conf(q1)),f.call('confirm',conf(q2))]);
 assert.deepEqual(rr.map(r=>r.status).sort(),[200,409]);assert.equal(await stock(f),0);assert.equal(await rows(f,'sf_outbox'),2);
});
test('Input validation and unknown catalog item fail without reserving or creating summaries',async()=>{
 const f=await fixture();
 for(const over of [{qty:0},{qty:1.5},{qty:'2'},{qty:101},{deliveryAddress:''},{shopperId:null},{requestKey:'x'.repeat(121)}])
  assert.equal((await f.call('quote',{...f.body,...over})).status,400);
 assert.equal((await f.call('quote',{...f.body,productId:'unknown'})).status,404);
 assert.equal(await rows(f,'sf_orders'),0);assert.equal(await stock(f),5);
});
test('Stock adapter failure after reservation rolls back order, inventory and outbox together',async()=>{
 const f=await fixture(),q=await quote(f);
 class BrokenStore extends MockStoreAdapter { async reserve(...args){await super.reserve(...args);throw new Error('injected local store failure');} }
 const broken=new ShopperSandbox(pools.appPool,{store:new BrokenStore()});
 await assert.rejects(broken.confirm(f.tenantId,conf(q),{actorId:f.userId,tenantSig:f.sig,sessionHash:f.sh,userId:f.userId}),/injected local store failure/);
 assert.equal(await stock(f),5);assert.equal(await rows(f,'sf_outbox'),0);
 assert.equal((await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).order.status,'summary');
 assert.equal((await f.call('confirm',conf(q))).status,200);
});
test('Outbox failure never cancels confirmed order; backoff, attention and explicit retry are durable',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 class BrokenMessages extends MockMessageAdapter {async send(){throw new Error('do not log private payload');}}
 const broken=new ShopperSandbox(pools.appPool,{messages:new BrokenMessages(pools.appPool)});
 assert.equal((await broken.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).results.length,2);
 assert.equal((await broken.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).results.length,0,'backoff enforced');
 await due(f);await broken.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});await due(f);await broken.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 let s=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.equal(s.order.status,'confirmed');assert.equal(await stock(f),3);
 assert.ok(s.notifications.every(e=>e.status==='attention'&&e.attempts===3&&e.last_error==='mock_send_failed'));
 assert.equal((await svc.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).results.length,0);
 for(const e of s.notifications) await svc.retry(f.tenantId,{notificationId:e.id},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 await svc.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});assert.equal(await rows(f,'sf_message_sink'),2);
});
test('Accept-then-lost-ack retry across service recreation does not duplicate mock messages',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 class LostAck extends MockMessageAdapter {async send(...args){await super.send(...args);throw new Error('simulated lost ack');}}
 await new ShopperSandbox(pools.appPool,{messages:new LostAck(pools.appPool)}).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.equal(await rows(f,'sf_message_sink'),2);await due(f);
 await new ShopperSandbox(pools.appPool).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.equal(await rows(f,'sf_message_sink'),2);
 const st=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.ok(st.notifications.every(e=>e.status==='sent'&&e.attempts===2));
});
test('Concurrent dispatchers accept each notification once',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 await Promise.all(Array.from({length:6},()=>new ShopperSandbox(pools.appPool).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})));
 assert.equal(await rows(f,'sf_message_sink'),2);
 const st=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.ok(st.notifications.every(e=>e.attempts===1));
});
test('Tenant isolation in HTTP and RLS; section access required; unauthenticated callers denied',async()=>{
 const a=await fixture(),b=await fixture(),q=await quote(a);
 const path=`${base}/api/tenants/${a.tenantId}/sandbox/shopper/confirm`;
 assert.equal((await post(path,conf(q))).status,401);assert.equal((await post(path,conf(q),b.token)).status,404);
 assert.equal((await b.call('confirm',conf(q))).status,404);
 const seen=await db(b,c=>c.query('select * from sf_orders where id=$1',[q.order.id]));assert.equal(seen.rowCount,0);
 const member=await fixture();
 await post(`${base}/api/tenants/${a.tenantId}/members`,{email:`sandbox${n}@example.test`,sections:['inbox']},a.token);
 assert.equal((await post(path,conf(q),member.token)).status,403);
 assert.equal(await stock(a),5);
});
test('Normal application disables sandbox routes even for a logged-in merchant',async()=>{
 const f=await fixture(),normal=createApp(repo,{rateLimitMax:1000});
 await new Promise(r=>normal.listen(0,'127.0.0.1',r));
 try{assert.equal((await post(`http://127.0.0.1:${normal.address().port}/api/tenants/${f.tenantId}/sandbox/shopper/catalog`,{},f.token)).status,404);}
 finally{normal.closeAllConnections();await new Promise(r=>normal.close(r));}
});

// These tests kill only the child they created. The database stays owned by this test process.
async function launchWorker(mode,tenantId,input,actorId,tenantSig,sessionHash,userId){
 const {fork}=await import('node:child_process');
 const child=fork(new URL('../test-fixtures/shopper-worker.mjs',import.meta.url),[],{
  env:{...process.env,SHOPPER_CRASH_TEST:'1'},stdio:['ignore','pipe','pipe','ipc'],
 });
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 const stage=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('worker checkpoint timeout'));},10000);
  child.once('error',e=>{clearTimeout(timer);reject(e);});
  child.once('message',m=>{clearTimeout(timer);resolve(m.stage);});
  child.once('exit',()=>{clearTimeout(timer);reject(new Error('worker exited before checkpoint'));});
 });
 child.send({mode,tenantId,input,actorId,tenantSig,sessionHash,userId});
 try{return {child,exited,stage:await stage};}catch(e){child.kill('SIGKILL');await exited;throw e;}
}

test('Real process kill after stock reservation rolls back all uncommitted order effects',async()=>{
 const f=await fixture(),q=await quote(f);
 const worker=await launchWorker('after-reserve',f.tenantId,conf(q),f.userId,f.sig,f.sh,f.userId);
 try{assert.equal(worker.stage,'stock_reserved_uncommitted');}
 finally{worker.child.kill('SIGKILL');await worker.exited;}
 assert.equal(await stock(f),5);assert.equal(await rows(f,'sf_outbox'),0);
 assert.equal((await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).order.status,'summary');
 assert.equal((await f.call('confirm',conf(q))).status,200);assert.equal(await stock(f),3);
});

test('Real process kill after local message acceptance recovers in a new process without duplicate inbox entries',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const crashed=await launchWorker('after-accept',f.tenantId,undefined,undefined,f.sig,f.sh,f.userId);
 try{assert.equal(crashed.stage,'mock_accepted');assert.equal(await rows(f,'sf_message_sink'),1);}
 finally{crashed.child.kill('SIGKILL');await crashed.exited;}
 await db(f,c=>c.query("update sf_outbox set lease_expires_at=now()-interval '1 second' where tenant_id=$1 and status='processing'",[f.tenantId]));
 const recovered=await launchWorker('dispatch',f.tenantId,undefined,undefined,f.sig,f.sh,f.userId);
 assert.equal(recovered.stage,'completed');assert.deepEqual(await recovered.exited,{code:0,signal:null});
 assert.equal(await rows(f,'sf_message_sink'),2);assert.equal(await stock(f),3);
 const st=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.ok(st.notifications.every(e=>e.status==='sent'));
});

test('Orders-only member cannot reprice/restock; product edits require their own section',async()=>{
 const f=await fixture(),member=await fixture();
 await post(`${base}/api/tenants/${f.tenantId}/members`,{email:`sandbox${n}@example.test`,sections:['orders']},f.token);
 const url=`${base}/api/tenants/${f.tenantId}/sandbox/shopper/catalog`;
 const edit={id:'shirt',title:'changed',unitPriceMinor:1,shippingMinor:0,stock:999,expectedVersion:1,expectedStock:5};
 assert.equal((await post(url,edit,member.token)).status,403);assert.equal(await stock(f),5);
});
test('Absolute stock edit with a stale observed stock cannot undo a reservation',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const r=await f.call('catalog',{id:'shirt',title:'x',unitPriceMinor:35000,shippingMinor:7000,stock:50,expectedVersion:1,expectedStock:5});
 assert.equal(r.status,409);assert.equal((await r.json()).code,'catalog_conflict');assert.equal(await stock(f),3);
 const read=await(await f.call('catalog-read',{id:'shirt'})).json();assert.equal(read.product.stock,3);
 assert.equal((await f.call('catalog',{id:'shirt',title:'x',unitPriceMinor:35000,shippingMinor:7000,stock:50,expectedVersion:read.product.version,expectedStock:read.product.stock})).status,200);
});
test('Small pools of size 1 and 2 do not starve while several workers dispatch',async()=>{
 const pg=(await import('pg')).default;
 for(const max of [1,2]){
  const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
  const pool=new pg.Pool({host:'127.0.0.1',port:Number(process.env.PG_PORT),user:'wakeel_app',password:'wakeel_app_dev',database:'wakeel',max,connectionTimeoutMillis:1500});
  try{await Promise.all(Array.from({length:4},()=>new ShopperSandbox(pool).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})));}
  finally{await pool.end();}
  assert.equal(await rows(f,'sf_message_sink'),2);
 }
});
test('Outbox claims use creation sequence rather than random event IDs',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const expected=(await db(f,c=>c.query('select id from sf_outbox where tenant_id=$1 order by queue_seq',[f.tenantId]))).rows.map(x=>x.id);
 class Recording extends MockMessageAdapter {seen=[];async send(t,e){this.seen.push(e.id);return super.send(t,e);}}
 const adapter=new Recording(pools.appPool);await new ShopperSandbox(pools.appPool,{messages:adapter}).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 assert.deepEqual(adapter.seen,expected);
});
test('Quote replay rejects expired or catalog-stale summaries and never reissues the raw proof',async()=>{
 const f=await fixture(),q=await quote(f);
 const replay=await quote(f);assert.equal(replay.proofUnavailable,true);assert.equal('confirmationToken' in replay,false);
 await db(f,c=>c.query("update sf_orders set expires_at=now()-interval '1 second' where tenant_id=$1",[f.tenantId]));
 assert.equal((await(await f.call('quote',f.body)).json()).code,'summary_expired');
 const fresh=await(await f.call('quote',{...f.body,requestKey:'new'})).json();
 await f.call('catalog',{id:'shirt',title:'new',unitPriceMinor:40000,shippingMinor:7000,stock:5,expectedVersion:1,expectedStock:5});
 assert.equal((await(await f.call('quote',{...f.body,requestKey:'new'})).json()).code,'summary_changed');
 assert.notEqual(fresh.order.id,q.order.id);
});
test('Local actor, consent version and agreed summary are recorded; raw proof is not stored',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const row=(await db(f,c=>c.query('select * from sf_orders where tenant_id=$1',[f.tenantId]))).rows[0];
 assert.equal(row.quote_actor_id,f.userId);assert.equal(row.confirmed_actor_id,f.userId);
 assert.equal(row.consent_version,'sandbox-consent-v1');assert.ok(row.proof_consumed_at);
 assert.equal(row.agreed_summary.totalMinor,77000);assert.equal(row.agreed_summary.catalogVersion,1);
 assert.ok(row.confirmation_hash);assert.ok(row.summary_hash);assert.equal(JSON.stringify(row).includes(q.confirmationToken),false);
 assert.equal(q.order.consent.mode,'merchant_simulation');assert.equal(q.order.consent.shopperIdentityVerified,false);
});
test('A different merchant member cannot impersonate the local quote actor through JSON',async()=>{
 const f=await fixture(),q=await quote(f),member=await fixture();
 await post(`${base}/api/tenants/${f.tenantId}/members`,{email:`sandbox${n}@example.test`,sections:['orders']},f.token);
 const r=await post(`${base}/api/tenants/${f.tenantId}/sandbox/shopper/confirm`,{...conf(q),actorId:f.userId},member.token);
 assert.equal(r.status,403);assert.equal((await r.json()).code,'actor_mismatch');assert.equal(await stock(f),5);
});
test('Tenant catalog/active-summary caps are enforced and explicit cleanup removes expired data',async()=>{
 const f=await fixture();
 await db(f,c=>c.query(`insert into sf_catalog(tenant_id,id,title,unit_minor,shipping_minor,stock)
  select $1,'cap-'||n,'test',100,10,5 from generate_series(1,99) n`,[f.tenantId]));
 assert.equal((await f.call('catalog',{id:'over-cap',title:'x',unitPriceMinor:100,shippingMinor:10,stock:5})).status,429);
 for(let i=0;i<100;i++)assert.equal((await f.call('quote',{...f.body,requestKey:'limit-'+i})).status,200);
 assert.equal((await f.call('quote',{...f.body,requestKey:'limit-over'})).status,429);
 await db(f,c=>c.query("update sf_orders set expires_at=now()-interval '2 days' where tenant_id=$1",[f.tenantId]));
 assert.equal((await(await f.call('cleanup')).json()).removed,100);
 assert.equal(await rows(f,'sf_orders'),0);assert.equal((await f.call('quote',f.body)).status,200);
});
test('Erasure redacts summaries and already accepted mock payloads, suppressing pending sends',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));await f.call('dispatch');
 const q2=await(await f.call('quote',{...f.body,requestKey:'another'})).json();await f.call('confirm',conf(q2));
 const erased=await(await f.call('erase',{shopperId:f.body.shopperId})).json();assert.equal(erased.erased,2);
 assert.equal((await f.call('confirm',conf(q))).status,404);
 const data=await db(f,async c=>{
  const tables={};for(const t of ['sf_orders','sf_outbox','sf_message_sink'])tables[t]=(await c.query(`select * from ${t} where tenant_id=$1`,[f.tenantId])).rows;
  return tables;
 });
 const serialized=JSON.stringify(data);assert.equal(serialized.includes(f.body.shopperId),false);assert.equal(serialized.includes(f.body.deliveryAddress),false);
 assert.ok(data.sf_orders.every(x=>!x.confirmation_hash&&!x.summary_hash));
 assert.equal((await svc.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).results.length,0);assert.equal(await stock(f),1);
});
test('Erasure during a paused send cannot write an old payload afterwards',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 let release,ready;const gate=new Promise(r=>release=r),entered=new Promise(r=>ready=r);
 class Gated extends MockMessageAdapter {async send(...args){ready();await gate;return super.send(...args);}}
 const running=new ShopperSandbox(pools.appPool,{messages:new Gated(pools.appPool)}).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 await entered;await f.call('erase',{shopperId:f.body.shopperId});release();await running;
 assert.equal(await rows(f,'sf_message_sink'),0);assert.equal(await stock(f),3);
});
test('A late worker acknowledgement cannot overwrite a newer lease outcome',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 let release,ready;const gate=new Promise(r=>release=r),entered=new Promise(r=>ready=r);
 class Gated extends MockMessageAdapter {n=0;async send(...args){const receipt=await super.send(...args);if(++this.n===1){ready();await gate;}return receipt;}}
 const running=new ShopperSandbox(pools.appPool,{messages:new Gated(pools.appPool)}).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 await entered;await db(f,c=>c.query("update sf_outbox set lease_expires_at=now()-interval '1 second' where tenant_id=$1 and status='processing'",[f.tenantId]));
 await svc.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});release();const late=await running;
 assert.ok(late.results.some(e=>e.state==='stale_lease'));assert.equal(await rows(f,'sf_message_sink'),2);
 const st=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});assert.ok(st.notifications.every(e=>e.status==='sent'));
});
test('Cleanup deletes only expired unconfirmed summaries, preserving old confirmed order/audit evidence',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));await f.call('dispatch');
 await db(f,c=>c.query("update sf_orders set created_at=now()-interval '8 days' where tenant_id=$1",[f.tenantId]));
 const expired=await(await f.call('quote',{...f.body,requestKey:'expired-remove'})).json();
 await db(f,c=>c.query("update sf_orders set expires_at=now()-interval '2 days' where tenant_id=$1 and id=$2",[f.tenantId,expired.order.id]));
 const fresh=await(await f.call('quote',{...f.body,requestKey:'fresh-keep'})).json();
 assert.equal((await(await f.call('cleanup')).json()).removed,1);
 assert.equal(await rows(f,'sf_outbox'),2);assert.equal(await rows(f,'sf_message_sink'),2);
 const retained=(await db(f,c=>c.query('select * from sf_orders where tenant_id=$1 and id=$2',[f.tenantId,q.order.id]))).rows[0];
 assert.equal(retained.status,'confirmed');assert.equal(retained.agreed_summary.totalMinor,77000);assert.ok(retained.proof_consumed_at);assert.ok(retained.confirmed_actor_ref);
 assert.equal((await svc.status(f.tenantId,{orderId:fresh.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId})).order.status,'summary');
 assert.equal(await stock(f),3);
});

test('Killing a later batch item preserves earlier message acknowledgements and attempts',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const worker=await launchWorker('second-accept',f.tenantId,undefined,undefined,f.sig,f.sh,f.userId);
 try{
  assert.equal(worker.stage,'mock_accepted');
  const st=await svc.status(f.tenantId,{orderId:q.order.id,shopperId:f.body.shopperId},{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
  assert.equal(st.notifications.filter(e=>e.status==='sent'&&e.attempts===1).length,1);
  assert.equal(st.notifications.filter(e=>e.status==='processing'&&e.attempts===1).length,1);
 }finally{worker.child.kill('SIGKILL');await worker.exited;}
 await db(f,c=>c.query("update sf_outbox set lease_expires_at=now()-interval '1 second' where tenant_id=$1 and status='processing'",[f.tenantId]));
 await svc.dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});assert.equal(await rows(f,'sf_message_sink'),2);
});
test('Owner-only erasure and cleanup cannot be invoked by an orders member',async()=>{
 const f=await fixture(),member=await fixture();
 await post(`${base}/api/tenants/${f.tenantId}/members`,{email:`sandbox${n}@example.test`,sections:['orders']},f.token);
 for(const a of ['erase','cleanup'])assert.equal((await post(`${base}/api/tenants/${f.tenantId}/sandbox/shopper/${a}`,{shopperId:f.body.shopperId},member.token)).status,403);
});
test('Rolling-day and total retained-order caps do not depend on active summary count',async()=>{
 for(const kind of ['daily','retained']){
  const f=await fixture(),q=await quote(f),count=kind==='daily'?500:1000;
  await db(f,c=>c.query(`insert into sf_orders(tenant_id,id,shopper_id,request_key,request_hash,product_id,qty,title,unit_minor,shipping_minor,total_minor,catalog_version,delivery_address,expires_at,created_at)
   select tenant_id,'quota-'||n,shopper_id,'quota-'||n,request_hash,product_id,qty,title,unit_minor,shipping_minor,total_minor,catalog_version,delivery_address,
    now()-interval '1 hour',case when $2='retained' then now()-interval '2 days' else now() end
   from sf_orders cross join generate_series(1,$3::int) n where tenant_id=$1 and id=$4`,[f.tenantId,kind,count,q.order.id]));
  const r=await f.call('quote',{...f.body,requestKey:'cap-over'});assert.equal(r.status,429);assert.equal((await r.json()).code,'tenant_limit');
 }
});

test('A catalog write racing an uncommitted reservation waits and then rejects stale absolute stock',async()=>{
 const f=await fixture(),q=await quote(f);
 let release,ready;const gate=new Promise(r=>release=r),entered=new Promise(r=>ready=r);
 class Reserving extends MockStoreAdapter {async reserve(...args){await super.reserve(...args);ready();await gate;}}
 const confirmed=new ShopperSandbox(pools.appPool,{store:new Reserving()}).confirm(f.tenantId,conf(q),{actorId:f.userId,tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 await entered;
 const edit=f.call('catalog',{id:'shirt',title:'x',unitPriceMinor:35000,shippingMinor:7000,stock:50,expectedVersion:1,expectedStock:5});
 release();await confirmed;assert.equal((await edit).status,409);assert.equal(await stock(f),3);
});
test('A single-use summary proof cannot authorize a different order with the same total',async()=>{
 const f=await fixture(),q1=await quote(f),q2=await(await f.call('quote',{...f.body,requestKey:'separate'})).json();
 await f.call('confirm',conf(q1));
 const r=await f.call('confirm',conf(q2,{confirmationToken:q1.confirmationToken}));
 assert.equal(r.status,403);assert.equal(await stock(f),3);assert.equal(await rows(f,'sf_outbox'),2);
});

test('Confirmed history does not consume the unconfirmed-record quota or get purged to resume sales',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 await db(f,c=>c.query(`insert into sf_orders(tenant_id,id,shopper_id,request_key,request_hash,product_id,qty,title,unit_minor,shipping_minor,total_minor,catalog_version,delivery_address,expires_at,created_at,status)
  select tenant_id,'history-'||n,shopper_id,'history-'||n,request_hash,product_id,qty,title,unit_minor,shipping_minor,total_minor,catalog_version,delivery_address,
   now()-interval '8 days',now()-interval '8 days','confirmed'
  from sf_orders cross join generate_series(1,1001) n where tenant_id=$1 and id=$2`,[f.tenantId,q.order.id]));
 assert.equal((await f.call('quote',{...f.body,requestKey:'can-continue'})).status,200);
 assert.equal((await(await f.call('cleanup')).json()).removed,0);
 assert.equal(await rows(f,'sf_orders'),1003);
});
test('Deleting a local actor account nulls account links but retains pseudonymous commercial audit history',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 const before=(await pools.adminPool.query(`select quote_actor_ref,confirmed_actor_ref,
  encode(sha256(convert_to(to_json(quote_actor_id)::text,'UTF8')),'hex') as backfill_ref
  from sf_orders where tenant_id=$1`,[f.tenantId])).rows[0];
 assert.ok(before.quote_actor_ref);assert.equal(before.quote_actor_ref,before.backfill_ref);assert.equal(before.quote_actor_ref,before.confirmed_actor_ref);
 await pools.adminPool.query('delete from users where id=$1',[f.userId]);
 const row=(await pools.adminPool.query('select * from sf_orders where tenant_id=$1',[f.tenantId])).rows[0];
 assert.equal(row.quote_actor_id,null);assert.equal(row.confirmed_actor_id,null);
 assert.equal(row.quote_actor_ref,before.quote_actor_ref);assert.equal(row.confirmed_actor_ref,before.confirmed_actor_ref);
 assert.equal(row.agreed_summary.totalMinor,77000);assert.equal(row.status,'confirmed');assert.equal(row.audit_policy,'sandbox-confirmed-retained-v1');
});
test('Erasure waits for an actual uncommitted inbox write, then redacts it after that transaction commits',async()=>{
 const f=await fixture(),q=await quote(f);await f.call('confirm',conf(q));
 let release,ready;const gate=new Promise(r=>release=r),entered=new Promise(r=>ready=r);
 class UncommittedSink extends MockMessageAdapter {async beforeCommit(){ready();await gate;}}
 const running=new ShopperSandbox(pools.appPool,{messages:new UncommittedSink(pools.appPool)}).dispatch(f.tenantId,{tenantSig:f.sig,sessionHash:f.sh,userId:f.userId});
 await entered;
 const erasing=f.call('erase',{shopperId:f.body.shopperId});
 let observedBlocked=false;
 try{
  for(let i=0;i<40;i++){
   const r=await pools.adminPool.query(`select count(*)::int as n from pg_stat_activity where datname='wakeel'
    and wait_event_type='Lock' and query like 'select id from sf_orders%for update'`);
   if(r.rows[0].n){observedBlocked=true;break;}
   await new Promise(r=>setTimeout(r,10));
  }
 }finally{release();}
 assert.equal((await erasing).status,200);await running;
 assert.equal(observedBlocked,true,'actual erasure transaction waited on the order row lock');
 const sink=(await db(f,c=>c.query('select payload from sf_message_sink where tenant_id=$1',[f.tenantId]))).rows;
 assert.equal(sink.length,1,'the inbox write really committed before erasure');
 assert.ok(sink.every(r=>r.payload.erased===true));
 const row=(await db(f,c=>c.query('select * from sf_orders where tenant_id=$1',[f.tenantId]))).rows[0];
 assert.equal(row.delivery_address,'[erased]');assert.equal(row.agreed_summary.totalMinor,77000,'commercial evidence survives personal-data erasure');
 assert.equal(await stock(f),3);
});

// تعليمات المالك الصوتية 2026-11-22: لا طلب بلا بيانات عميل مكتملة ومتحققة قبل التأكيد الصريح.
test('Order requires validated customer data: 11-digit phone, payment method; confirmed order carries them',async()=>{
 const f=await fixture();
 const miss=await f.call('quote',{...f.body,requestKey:'r2',customerPhone:undefined});
 assert.equal(miss.status,400);
 const short=await f.call('quote',{...f.body,requestKey:'r3',customerPhone:'010123'});
 assert.equal(short.status,400);assert.equal((await short.json()).code,'invalid_phone');
 const landline=await f.call('quote',{...f.body,requestKey:'r4',customerPhone:'0223456789'});
 assert.equal(landline.status,400);
 const badPay=await f.call('quote',{...f.body,requestKey:'r5',paymentMethod:'paypal'});
 assert.equal(badPay.status,400);assert.equal((await badPay.json()).code,'invalid_payment');
 const noName=await f.call('quote',{...f.body,requestKey:'r6',customerName:''});
 assert.equal(noName.status,400);
 const q=await quote(f);
 assert.equal(q.order.customerName,'عميل تجريبي');assert.equal(q.order.customerPhone,'01012345678');assert.equal(q.order.paymentMethod,'cash');
 const confirmed=await (await f.call('confirm',conf(q))).json();
 assert.equal(confirmed.order.status,'confirmed');assert.equal(confirmed.order.customerPhone,'01012345678');
 assert.equal(confirmed.order.paymentMethod,'cash');
});
