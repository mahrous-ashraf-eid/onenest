import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,rm,symlink,copyFile} from 'node:fs/promises';
process.env.PG_PORT='5493';process.env.PG_DATA_DIR=fixtureDatabaseDir();
for(const revision of ['d4acae8','fa72aa1'])test(`${revision} applied 062 upgrades forward to 063 without resetting rows or event history`,async()=>{
 const stage=fixtureDatabaseDir();
 await rm(stage,{recursive:true,force:true});await mkdir(stage,{recursive:true});
 const root=new URL('../../../',import.meta.url).pathname;
 const archive=execFileSync('git',['-C',root,'archive',revision,'apps/api'],{maxBuffer:16*1024*1024});execFileSync('tar',['-x','-C',stage],{input:archive});
 await symlink(root+'node_modules',stage+'/apps/api/node_modules','dir');
 const {bootDb,withCtx,migrate}=await import(stage+'/apps/api/src/db.mjs');
 const {Repo,tokenHash}=await import(stage+'/apps/api/src/repo.mjs');
 const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools);
 try{
  const s=await repo.signup({email:'out-upgrade@x.test',password:'test-only-password',businessName:'Existing ledger'});
  const ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
  const q=(sql,args=[])=>withCtx(pools.appPool,ctx,async c=>(await c.query(sql,args)).rows[0].r);
  const p=await q('select prepare_outbound($1,$2,$3) as r',['existing','+201012345678',{text:'Existing exact snapshot'}]);
  const c=await q('select claim_outbound_local($1) as r',[p.id]);
  const before=(await pools.adminPool.query('select * from outbound_ledger order by id')).rows;
  const history=(await pools.adminPool.query('select * from outbound_ledger_events order by id')).rows;
  assert.equal((await pools.adminPool.query("select count(*)::int n from _migrations where name='063_outbound_boundary_repair.sql'")).rows[0].n,0);
  await copyFile(new URL('../migrations/063_outbound_boundary_repair.sql',import.meta.url),stage+'/apps/api/migrations/063_outbound_boundary_repair.sql');
  assert.deepEqual(await migrate(pools.adminPool),['063_outbound_boundary_repair.sql']);
  assert.deepEqual((await pools.adminPool.query('select * from outbound_ledger order by id')).rows,before);
  assert.deepEqual((await pools.adminPool.query('select * from outbound_ledger_events order by id')).rows,history);
  assert.deepEqual(await migrate(pools.adminPool),[]);
  const late=await withCtx(pools.appPool,ctx,async client=>{
   await pools.adminPool.query("update outbound_ledger set lease_until=clock_timestamp()+interval '60 milliseconds' where id=$1",[p.id]);
   await client.query('select pg_sleep(0.12)');
   return (await client.query('select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.upgrade-late'])).rows[0].r;
  });assert.equal(late.state,'unknown');
  const p2=await q('select prepare_outbound($1,$2,$3) as r',['revoked','+201012345678',{text:'Second snapshot'}]);
  const blocker=await pools.adminPool.connect();let pending;
  try{
   await blocker.query('begin');await blocker.query("select pg_advisory_xact_lock(hashtextextended('outbound:'||$1,0))",[s.tenantId]);
   pending=q('select claim_outbound_local($1) as r',[p2.id]).then(value=>({value}),error=>({error}));
   let waiting=false;for(let i=0;i<100;i++){
    waiting=(await pools.adminPool.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) as waiting")).rows[0].waiting;
    if(waiting)break;await new Promise(r=>setTimeout(r,5));
   }assert.equal(waiting,true);
   await pools.adminPool.query('update sessions set revoked_at=clock_timestamp() where token=$1',[tokenHash(s.token)]);
   await blocker.query('commit');assert.match((await pending).error?.message||'',/live signed owner/);
  }finally{await blocker.query('rollback');blocker.release();if(pending)await pending;}
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1',[p2.id])).rows[0].state,'prepared');
 }finally{await pools.stop();await rm(stage,{recursive:true,force:true});}
});
