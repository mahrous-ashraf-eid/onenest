import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5902';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');let pools,repo,seq=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});after(async()=>pools.stop());
async function fresh(){const s=await repo.signup({email:`lc${++seq}@x.test`,password:'test-only-password',businessName:'Local cost'});return {...s,ctx:{tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)}};}
const q=(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0].r);
const grant=(s,cap='100')=>q(s,"select create_local_cost_grant('fixture-account','sales-reply','fixture-recipient','USD',6,$1,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r",[cap]);
const valid='2026-12-22T00:00:00Z';
const reserve=(s,g,key='op',max='30',hash='a'.repeat(64))=>q(s,'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r',[g.id,g.revision,key,hash,'USD',6,max,'fixture-rate',valid]);
const settle=(s,r,key='settle',kind='settled',actual='20')=>q(s,'select settle_local_cost($1,$2,$3,$4,$5,$6) as r',[r.id,key,kind,actual,'USD',6]);
const state=async g=>(await pools.adminPool.query('select * from local_cost_grants where id=$1',[g.id])).rows[0];
test('concurrent reservations cannot oversubscribe durable grant cap',async()=>{
 const s=await fresh(),g=await grant(s);const all=await Promise.all(Array.from({length:10},(_,i)=>reserve(s,g,'op'+i)));
 assert.equal(all.filter(x=>x.id).length,3);assert.equal(all.filter(x=>x.error==='cap').length,7);assert.equal((await state(g)).reserved,'90');assert.ok(all.filter(x=>x.id).every(x=>x.sendAuthorized===false));
});
test('operation identity binds grant revision envelope maximum and rate; replay is inert',async()=>{
 const s=await fresh(),g=await grant(s),r=await reserve(s,g);assert.equal((await reserve(s,g)).id,r.id);
 assert.equal((await reserve(s,g,'op','31')).error,'operation-conflict');assert.equal((await reserve(s,g,'op','30','b'.repeat(64))).error,'operation-conflict');
 const other=await grant(s);assert.equal((await reserve(s,other)).error,'operation-conflict');assert.equal((await state(g)).reserved,'30');
});
test('settlement uniqueness and durable stop survive concurrent replays',async()=>{
 const s=await fresh(),g=await grant(s),r=await reserve(s,g);
 const all=await Promise.all(Array.from({length:8},()=>settle(s,r,'receipt','settled','50')));assert.ok(all.every(x=>x.state==='settled'));assert.equal(all.filter(x=>x.duplicate).length,7);
 const st=await state(g);assert.equal(st.spent,'50');assert.equal(st.reserved,'0');assert.equal(st.stopped,true);
 assert.equal((await reserve(s,g,'next')).error,'inactive-or-stale');assert.equal((await settle(s,r,'different','settled','50')).error,'settlement-conflict');
});
test('unknown retains cash hold and cannot be released by no-charge claim',async()=>{
 const s=await fresh(),g=await grant(s),r=await reserve(s,g);
 assert.equal((await settle(s,r,null,'unknown',null)).state,'held');assert.equal((await settle(s,r,null,'unknown',null)).state,'held');
 assert.equal((await settle(s,r,'no','no-charge','0')).error,'reconciliation-required');assert.equal((await state(g)).reserved,'30');
 assert.equal((await settle(s,r,'actual','settled','25')).state,'settled');assert.equal((await state(g)).spent,'25');
});
test('revocation stops new reservations without releasing existing obligations',async()=>{
 const s=await fresh(),g=await grant(s),r=await reserve(s,g);await q(s,'select revoke_local_cost_grant($1) as r',[g.id]);
 assert.equal((await reserve(s,g,'new')).error,'inactive-or-stale');assert.equal((await state(g)).reserved,'30');
 assert.equal((await settle(s,r,'verified-fixture','settled','10')).state,'settled');assert.equal((await state(g)).reserved,'0');
});
test('no cross-tenant access, direct tables or stale owner authority',async()=>{
 const a=await fresh(),b=await fresh(),g=await grant(a),r=await reserve(a,g);
 assert.equal((await reserve(b,g)).error,'not-found');assert.equal((await settle(b,r)).error,'not-found');
 for(const table of ['local_cost_grants','local_cost_reservations','local_cost_events'])await assert.rejects(pools.appPool.query('select * from '+table),/permission denied/);
 await pools.adminPool.query('update sessions set revoked_at=clock_timestamp() where token=$1',[tokenHash(a.token)]);await assert.rejects(reserve(a,g,'revoked'),/live signed owner/);
});
test('one settlement identifier cannot settle different reservations',async()=>{
 const s=await fresh(),g=await grant(s),a=await reserve(s,g,'a'),b=await reserve(s,g,'b');await settle(s,a,'same');
 assert.equal((await settle(s,b,'same')).error,'settlement-key-conflict');assert.equal((await state(g)).reserved,'30');
});


test('wrong cost basis stale rates expired period and revision fail before new hold',async()=>{
 const s=await fresh(),g=await grant(s);
 const args=[g.id,g.revision,'op','a'.repeat(64),'USD',6,'30','fixture-rate',valid];
 for(const [index,bad] of [[1,2],[4,'EGP'],[5,2],[6,-1],[7,''],[8,'2000-01-01T00:00:00Z'],[8,null]]){
  const a=[...args];a[index]=bad;const out=await q(s,'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r',a);assert.ok(out.error);
 }
 await pools.adminPool.query("update local_cost_grants set ends_at=clock_timestamp()-interval '1 millisecond' where id=$1",[g.id]);
 assert.equal((await reserve(s,g)).error,'inactive-or-stale');assert.equal((await state(g)).reserved,'0');
});

test('settlement overflow stops grant durably and retains unresolved reservation',async()=>{
 const s=await fresh(),g=await grant(s,'9223372036854775807'),r=await reserve(s,g,'op','1');
 await pools.adminPool.query('update local_cost_grants set spent=9223372036854775807 where id=$1',[g.id]);
 const out=await settle(s,r,'overflow','settled','1');assert.equal(out.error,'overflow');assert.equal(out.stopped,true);
 const st=await state(g);assert.equal(st.stopped,true);assert.equal(st.reserved,'1');
});

test('authority revoked during cost-lock wait cannot reserve',async()=>{
 const s=await fresh(),g=await grant(s),blocker=await pools.adminPool.connect();let pending;
 try{
  await blocker.query('begin');await blocker.query("select pg_advisory_xact_lock(hashtextextended('local-cost:'||$1,0))",[s.tenantId]);
  pending=reserve(s,g).then(value=>({value}),error=>({error}));let waiting=false;
  for(let i=0;i<100;i++){waiting=(await pools.adminPool.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) as w")).rows[0].w;if(waiting)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(waiting,true);await pools.adminPool.query("update memberships set role='member' where tenant_id=$1 and user_id=$2",[s.tenantId,s.userId]);
  await blocker.query('commit');assert.match((await pending).error?.message||'',/live signed owner/);assert.equal((await state(g)).reserved,'0');
 }finally{await blocker.query('rollback');blocker.release();if(pending)await pending;}
});


test('actual function-only overflow cannot be laundered into no-charge release',async()=>{
 const s=await fresh(),g=await grant(s,'9223372036854775807'),a=await reserve(s,g,'a','1'),b=await reserve(s,g,'b','1');
 const first=await settle(s,a,'max-charge','settled','9223372036854775807');assert.equal(first.state,'settled');
 const over=await settle(s,b,'overflow-attempt','settled','1');assert.equal(over.error,'overflow');
 for(const [key,kind,actual] of [['contradiction','no-charge','0'],['different-charge','settled','0'],[null,'unknown',null],['overflow-attempt','settled','1']]){
  assert.equal((await settle(s,b,key,kind,actual)).error,'reconciliation-required');
 }
 assert.equal((await settle(s,b,'overflow-attempt','settled','1')).duplicate,true);
 assert.equal((await pools.adminPool.query("select count(*)::int n from local_cost_events where reservation_id=$1 and event='overflow-held'",[b.id])).rows[0].n,1);
 const r=(await pools.adminPool.query('select * from local_cost_reservations where id=$1',[b.id])).rows[0];
 assert.equal(r.state,'held');assert.equal(r.reconciliation_required,true);assert.equal(r.outcome_uncertain,true);
 assert.equal(r.attempt_key,'overflow-attempt');assert.equal(r.attempt_actual,'1');assert.equal(r.attempt_kind,'settled');
 assert.equal((await state(g)).reserved,'1');assert.equal((await state(g)).stopped,true);
});
