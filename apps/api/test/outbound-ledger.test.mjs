import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5492';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});
after(async()=>{await pools.stop();});
async function fresh(){const s=await repo.signup({email:`out${++n}@x.test`,password:'test-only-password',businessName:'Local ledger'});return {...s,ctx:{tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)}};}
const q=async(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0]?.r);
const prepare=(s,key='intent-1',text='Local fixture',destination='+201012345678')=>q(s,'select prepare_outbound($1,$2,$3) as r',[key,destination,{text}]);
const claim=(s,id)=>q(s,'select claim_outbound_local($1) as r',[id]);
const record=(s,c,state,mid=null)=>q(s,'select record_outbound_local($1,$2,$3,$4,$5) as r',[c.id,c.leaseToken,c.generation,state,mid]);
const row=async id=>(await pools.adminPool.query('select * from outbound_ledger where id=$1',[id])).rows[0];
test('durable exact envelope identity, retries adopt same row and changed intent conflicts',async()=>{
 const s=await fresh();const first=await prepare(s);assert.equal(first.sendAuthorized,false);
 const all=await Promise.all(Array.from({length:8},()=>prepare(s)));assert.ok(all.every(x=>x.id===first.id&&x.duplicate));
 assert.equal((await prepare(s,'intent-1','Changed')).error,'intent-conflict');assert.equal((await prepare(s,'intent-1','Local fixture','+201099999999')).error,'intent-conflict');
 const r=await row(first.id);assert.equal(r.evidence_mode,'local_fixture');assert.deepEqual(r.content_snapshot,{text:'Local fixture'});
});
test('envelope rejects malformed data and never receives price/order/payment authority',async()=>{
 const s=await fresh();for(const [destination,content] of [['01012345678',{text:'x'}],['+201012345678',[]],['+201012345678',{x:42}],['+201012345678',{text:null}],['+201012345678',{text:42}],['+201012345678',{text:''}],['+201012345678',{text:'x',paid:true}],['+201012345678',null]]){
  assert.equal((await q(s,'select prepare_outbound($1,$2,$3) as r',['bad',destination,content])).error,'invalid-envelope');
 }
});
test('concurrent local claims have one winner; accepted only, never delivered',async()=>{
 const s=await fresh();const p=await prepare(s);const attempts=await Promise.all(Array.from({length:8},()=>claim(s,p.id)));const winners=attempts.filter(x=>x.claimed);assert.equal(winners.length,1);
 const c=winners[0];assert.equal(c.sendAuthorized,false);
 assert.equal((await record(s,c,'delivered','wamid.no')).error,'invalid-outcome');
 assert.equal((await record(s,c,'accepted')).error,'message-id-required');
 assert.equal((await record(s,c,'accepted','wamid.local')).state,'accepted');
 assert.equal((await record(s,c,'accepted','wamid.local')).error,'stale-fence');
 assert.equal((await claim(s,p.id)).claimed,false);
});
test('expired claim is uncertain and is never automatically retried',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id);
 await pools.adminPool.query("update outbound_ledger set lease_until=now()-interval '1 second' where id=$1",[p.id]);
 const expired=await claim(s,p.id);assert.equal(expired.state,'unknown');assert.equal(expired.retrySafe,false);
 assert.equal((await record(s,c,'accepted','wamid.late')).error,'stale-fence');assert.equal((await claim(s,p.id)).claimed,false);
 assert.equal((await prepare(s)).state,'unknown');
});
test('owner revocation fences pending work but does not claim in-flight cancellation',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id);
 const cancelled=await q(s,'select cancel_outbound($1) as r',[p.id]);assert.equal(cancelled.state,'unknown');
 assert.equal((await record(s,c,'accepted','wamid.cancel')).error,'stale-fence');
 const p2=await prepare(s,'intent-2');assert.equal((await q(s,'select cancel_outbound($1) as r',[p2.id])).state,'cancelled');
 assert.equal((await claim(s,p2.id)).claimed,false);assert.equal((await row(p.id)).generation,c.generation+1);
});
test('duplicate provider receipt ID cannot bind to two local intents',async()=>{
 const s=await fresh(),a=await prepare(s,'one'),b=await prepare(s,'two'),ca=await claim(s,a.id),cb=await claim(s,b.id);
 assert.equal((await record(s,ca,'accepted','wamid.unique')).state,'accepted');
 assert.equal((await record(s,cb,'accepted','wamid.unique')).error,'message-id-conflict');
 assert.equal((await record(s,cb,'unknown')).state,'unknown');
});
test('no unsigned/table access; cross-tenant, member and forged user cannot operate ledger',async()=>{
 const a=await fresh(),b=await fresh(),m=await fresh(),p=await prepare(a);
 await pools.adminPool.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'member',array['settings'])",[a.tenantId,m.userId]);
 assert.equal((await claim(b,p.id)).error,'not-found');
 await assert.rejects(pools.appPool.query('select * from outbound_ledger'),/permission denied/);
 await assert.rejects(pools.appPool.query('select claim_outbound_local($1)',[p.id]),/live signed owner/);
 const memberCtx={tenantId:a.tenantId,userId:m.userId,sessionHash:tokenHash(m.token),tenantSig:await repo.issueTenantContext(m.token,a.tenantId)};
 await assert.rejects(q({ctx:memberCtx},'select claim_outbound_local($1) as r',[p.id]),/live signed owner/);
 await assert.rejects(q({ctx:{...memberCtx,userId:a.userId}},'select claim_outbound_local($1) as r',[p.id]),/live signed owner/);
 const c=await claim(a,p.id);assert.equal((await q(b,'select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.cross'])).error,'not-found');
});

test('late accepted result after expiry stays unknown without asserting accepted',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id);
 await pools.adminPool.query("update outbound_ledger set lease_until=now()-interval '1 second' where id=$1",[p.id]);
 assert.equal((await record(s,c,'accepted','wamid.after-expiry')).state,'unknown');assert.equal((await row(p.id)).provider_message_id,null);
});

test('revoked owner session cannot claim or record a local outcome',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id);
 await pools.adminPool.query('update sessions set revoked_at=now() where token=$1',[tokenHash(s.token)]);
 await assert.rejects(claim(s,p.id),/live signed owner/);await assert.rejects(record(s,c,'accepted','wamid.revoked'),/live signed owner/);
 assert.equal((await row(p.id)).state,'leased');
});


test('wall-clock expiry within an existing transaction cannot record accepted',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id);
 const out=await withCtx(pools.appPool,s.ctx,async client=>{
  await pools.adminPool.query("update outbound_ledger set lease_until=clock_timestamp()+interval '80 milliseconds' where id=$1",[p.id]);
  await client.query('select pg_sleep(0.15)');
  return (await client.query('select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.transaction-expired'])).rows[0].r;
 });
 assert.equal(out.state,'unknown');assert.equal((await row(p.id)).provider_message_id,null);
});

test('lease grant uses boundary clock rather than transaction start',async()=>{
 const s=await fresh(),p=await prepare(s);
 const observed=await withCtx(pools.appPool,s.ctx,async client=>{
  await client.query('select pg_sleep(0.15)');
  const c=(await client.query('select claim_outbound_local($1) as r',[p.id])).rows[0].r;
  const stamp=(await client.query('select clock_timestamp() as boundary, now() as tx')).rows[0];return {c,stamp};
 });
 assert.equal(observed.c.claimed,true);
 const until=new Date((await row(p.id)).lease_until).getTime();
 assert.ok(until-new Date(observed.stamp.boundary).getTime()>59900,'full lease begins at claim boundary');
 assert.ok(until-new Date(observed.stamp.tx).getTime()>60100,'not anchored at old transaction start');
});

test('expiry while waiting on tenant lock cannot accept a stale result',async()=>{
 const s=await fresh(),p=await prepare(s),c=await claim(s,p.id),blocker=await pools.adminPool.connect();
 let pending;
 try {
  await blocker.query('begin');await blocker.query("select pg_advisory_xact_lock(hashtextextended('outbound:'||$1,0))",[s.tenantId]);
  await pools.adminPool.query("update outbound_ledger set lease_until=clock_timestamp()+interval '250 milliseconds' where id=$1",[p.id]);
  pending=record(s,c,'accepted','wamid.lock-expired');
  let waiting=false;
  for(let i=0;i<100;i++){
   waiting=(await pools.adminPool.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) as waiting")).rows[0].waiting;
   if(waiting)break;await new Promise(r=>setTimeout(r,5));
  }
  assert.equal(waiting,true,'record actually waited on advisory lock');
  await blocker.query('select pg_sleep(0.35)');await blocker.query('commit');
  assert.equal((await pending).state,'unknown');assert.equal((await row(p.id)).provider_message_id,null);
 }finally{await blocker.query('rollback');blocker.release();if(pending)await pending;}
});


test('session and membership revocation while waiting fences every ledger transition',async()=>{
 for(const revoke of ['session','membership'])for(const operation of ['prepare','claim','record','cancel']){
  const s=await fresh(),p=await prepare(s),c=operation==='record'?await claim(s,p.id):null;
  const blocker=await pools.adminPool.connect();let pending;
  try{
   await blocker.query('begin');await blocker.query("select pg_advisory_xact_lock(hashtextextended('outbound:'||$1,0))",[s.tenantId]);
   const action=operation==='prepare'?()=>prepare(s,'new-intent'):operation==='claim'?()=>claim(s,p.id):operation==='record'?()=>record(s,c,'accepted','wamid.revoked-wait'):()=>q(s,'select cancel_outbound($1) as r',[p.id]);
   pending=action().then(value=>({value}),error=>({error}));let waiting=false;
   for(let i=0;i<100;i++){
    waiting=(await pools.adminPool.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) as waiting")).rows[0].waiting;
    if(waiting)break;await new Promise(r=>setTimeout(r,5));
   }
   assert.equal(waiting,true,operation+' actually blocked');
   if(revoke==='session')await pools.adminPool.query('update sessions set revoked_at=clock_timestamp() where token=$1',[tokenHash(s.token)]);
   else await pools.adminPool.query("update memberships set role='member' where tenant_id=$1 and user_id=$2",[s.tenantId,s.userId]);
   await blocker.query('commit');const out=await pending;assert.match(out.error?.message||'',/live signed owner/,revoke+' '+operation);
   assert.equal((await row(p.id)).state,operation==='record'?'leased':'prepared');
   assert.equal((await pools.adminPool.query('select count(*)::int n from outbound_ledger where tenant_id=$1',[s.tenantId])).rows[0].n,1);
  }finally{await blocker.query('rollback');blocker.release();if(pending)await pending;}
 }
});
