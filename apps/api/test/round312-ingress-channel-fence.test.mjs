import{test}from'node:test';import assert from'node:assert/strict';import{setTimeout as delay}from'node:timers/promises';import{fixtureDatabaseDir}from'./fixture-database.mjs';process.env.PG_PORT='5720';process.env.PG_DATA_DIR=fixtureDatabaseDir();const{bootDb,withCtx,ProviderIngressContextError}=await import('../src/db.mjs');const{Repo,tokenHash}=await import('../src/repo.mjs');
const rejected=e=>e instanceof ProviderIngressContextError&&e.code==='42501';
for(const kind of ['meta','store'])for(const direction of ['ingress-first','revoke-first'])test(kind+' channel-only fence '+direction,{timeout:15000},async()=>{
 const p=await bootDb({fresh:true,owner:true}),tasks=[];let release,blocker;
 const track=promise=>{const result=promise.then(value=>({value}),error=>({error}));tasks.push(result);return result;};
 try{
  const repo=new Repo(p),s=await repo.signup({email:kind+'306@fixture.test',password:'fixture-only',businessName:'Fixture'}),u=await repo.userByToken(s.token);Object.assign(u,{_sessionHash:tokenHash(s.token),sigTenant:s.tenantId,tenantSig:await repo.issueTenantContext(s.token,s.tenantId)});
  const id=(await repo.createChannel(u,s.tenantId,{name:'Fixture'})).channel.id;
  const set=()=>kind==='meta'?repo.setChannelMetaConfig(u,s.tenantId,id,{phoneNumberId:'12345',verifyToken:'synthetic-verify-token',appSecret:'synthetic-app-secret',platform:'messenger'}):repo.setStoreConnectionConfig(u,s.tenantId,id,{platform:'wuilt',storeId:'synthetic-store',webhookSecret:'synthetic-webhook-secret'});
  const context=async()=>{const cfg=(await p.authPool.query('select get_'+(kind==='meta'?'channel_meta':'store_connection')+'_config($1) c',[id])).rows[0].c,issued=(await p.authPool.query('select issue_'+kind+'_channel_context($1,$2) c',[id,cfg.revision])).rows[0].c;return{tenantId:s.tenantId,channelId:id,tenantSig:issued.slice(issued.indexOf(':')+1)};};
  const waitLock=async fragment=>{for(let i=0;i<100;i++){if((await p.adminPool.query("select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and query like $1",['%'+fragment+'%'])).rowCount)return true;await delay(10);}return false;};
  await set();const ctx=await context();
  await assert.rejects(withCtx(p.appPool,{...ctx,repeatableRead:true},()=>assert.fail('must reject before callback')),rejected);
  if(direction==='ingress-first'){
  let entered;const ready=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
  const ingress=track(withCtx(p.appPool,ctx,async()=>{entered();await hold;return'committed';}));await Promise.race([ready,ingress.then(r=>{throw r.error||new Error('ingress ended before callback');})]);
  const rebind=track(p.adminPool.query("update tenant_channels set status='revoked' where id=$1 /* channel-only-312 */",[id]));assert.equal(await waitLock('channel-only-312'),true,'channel status write must wait behind ingress');
  release();release=null;assert.equal((await ingress).value,'committed');assert.equal((await rebind).value.rowCount,1);
  await assert.rejects(withCtx(p.appPool,ctx,()=>assert.fail('stale context must reject before callback')),rejected);
  }else{
  await p.adminPool.query("update tenant_channels set status='active' where id=$1",[id]);const fresh=await context();blocker=await p.adminPool.connect();await blocker.query('begin');await blocker.query("set local idle_in_transaction_session_timeout='5s'");await blocker.query("update tenant_channels set status='revoked' where id=$1",[id]);
  let called=false;const blocked=track(withCtx(p.appPool,fresh,()=>{called=true;}));assert.equal(await waitLock('provider_ingress_boundary'),true,'ingress must wait behind rebind');await blocker.query('commit');blocker.release();blocker=null;
  assert.ok(rejected((await blocked).error));assert.equal(called,false);
  }
 }finally{
  release?.();
  if(blocker){await blocker.query('rollback');blocker.release();}
  await Promise.all(tasks);
  await p.stop();
 }
});
