import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {mkdir,rm,symlink,copyFile} from 'node:fs/promises';
process.env.PG_PORT='5495';process.env.PG_DATA_DIR=fixtureDatabaseDir();
for(const legacy of ['held','released','settled'])test(`applied064 ${legacy} overflow gains review flags via forward migrations without rewriting history`,async()=>{
 const stage=fixtureDatabaseDir(),root=new URL('../../../',import.meta.url).pathname;
 await rm(stage,{recursive:true,force:true});await mkdir(stage,{recursive:true});
 const archive=execFileSync('git',['-C',root,'archive','12b476e','apps/api'],{maxBuffer:16*1024*1024});execFileSync('tar',['-x','-C',stage],{input:archive});await symlink(root+'node_modules',stage+'/apps/api/node_modules','dir');
 const {bootDb,withCtx,migrate}=await import(stage+'/apps/api/src/db.mjs');const {Repo,tokenHash}=await import(stage+'/apps/api/src/repo.mjs');const pools=await bootDb({fresh:true,owner:true});
 try{
  const repo=new Repo(pools),s=await repo.signup({email:'cost-upgrade@x.test',password:'test-only-password',businessName:'Local'});
  const ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
  const q=(sql,args=[])=>withCtx(pools.appPool,ctx,async c=>(await c.query(sql,args)).rows[0].r);
  const g=await q("select create_local_cost_grant('fixture','sales-reply','fixture','USD',6,9223372036854775807,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r");
  const reserve=key=>q("select reserve_local_cost($1,1,$2,$3,'USD',6,1,'fixture',clock_timestamp()+interval '1 hour') as r",[g.id,key,'a'.repeat(64)]);
  const a=await reserve('a'),b=await reserve('b');
  const settle=(id,key,kind,actual)=>q("select settle_local_cost($1,$2,$3,$4,'USD',6) as r",[id,key,kind,actual]);
  assert.equal((await settle(a.id,'max','settled','9223372036854775807')).state,'settled');assert.equal((await settle(b.id,'over','settled','1')).error,'overflow');
  if(legacy==='released')assert.equal((await settle(b.id,'contradictory-no','no-charge','0')).state,'released');
  if(legacy==='settled')assert.equal((await settle(b.id,'contradictory-zero','settled','0')).state,'settled');
  const original=(await pools.adminPool.query('select state,settlement_key,actual,settlement_kind from local_cost_reservations where id=$1',[b.id])).rows[0];
  const before=(await pools.adminPool.query('select * from local_cost_events order by id')).rows;
  const totals=(await pools.adminPool.query('select spent,reserved,stopped from local_cost_grants where id=$1',[g.id])).rows[0];
  await copyFile(new URL('../migrations/065_cost_overflow_hold.sql',import.meta.url),stage+'/apps/api/migrations/065_cost_overflow_hold.sql');
  assert.deepEqual(await migrate(pools.adminPool),['065_cost_overflow_hold.sql']);
  await copyFile(new URL('../migrations/066_legacy_overflow_review.sql',import.meta.url),stage+'/apps/api/migrations/066_legacy_overflow_review.sql');
  assert.deepEqual(await migrate(pools.adminPool),['066_legacy_overflow_review.sql']);assert.deepEqual(await migrate(pools.adminPool),[]);
  assert.deepEqual((await pools.adminPool.query('select * from local_cost_events order by id')).rows,before);
  assert.deepEqual((await pools.adminPool.query('select spent,reserved,stopped from local_cost_grants where id=$1',[g.id])).rows[0],totals);
  const r=(await pools.adminPool.query('select * from local_cost_reservations where id=$1',[b.id])).rows[0];assert.equal(r.state,legacy);assert.deepEqual((await pools.adminPool.query('select state,settlement_key,actual,settlement_kind from local_cost_reservations where id=$1',[b.id])).rows[0],original);assert.equal(r.reconciliation_required,true);assert.equal(r.attempt_actual,'1');assert.equal(r.attempt_key,null,'old064 did not retain attempt key; do not invent it');
  assert.equal((await settle(b.id,'no','no-charge','0')).error,'reconciliation-required');
 }finally{await pools.stop();await rm(stage,{recursive:true,force:true});}
});
