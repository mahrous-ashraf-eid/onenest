import{fixtureDatabaseDir}from'./fixture-database.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5491'; process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
const {createApp}=await import('../src/server.mjs');
let pools,repo,server,base,seq=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);server=createApp(repo,{rateLimitMax:10000});await new Promise(r=>server.listen(0,r));base='http://127.0.0.1:'+server.address().port;});
after(async()=>{server.closeAllConnections?.();await new Promise(r=>server.close(r));await pools.stop();});
const call=async(s,path,body)=>{const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(s?{authorization:'Bearer '+s.token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
const route=s=>'/api/tenants/'+s.tenantId+'/mock-publishing';
const fresh=()=>repo.signup({email:`pub${++seq}@x.test`,password:'test-only-password',businessName:'Local simulation'});
const policy=async(s,extra={})=>call(s,route(s)+'/policy',{enabled:true,startsAt:new Date(Date.now()-86400000).toISOString(),endsAt:new Date(Date.now()+20*86400000).toISOString(),dailyCap:2,...extra});
const seed=async(s)=>{
 const pid='pub-plan-'+seq;const d=new Date();d.setUTCDate(d.getUTCDate()+(6-d.getUTCDay()+7)%7+7);const day=d.toISOString().slice(0,10);
 await pools.adminPool.query('insert into content_plans(id,tenant_id,week_start,idempotency_key) values($1,$2,$3,$1)',[pid,s.tenantId,day]);
 for(let i=0;i<4;i++)await pools.adminPool.query("insert into plan_items(id,tenant_id,plan_id,day_index,caption,status) values($1,$2,$3,$4,$5,$6)",[pid+'-'+i,s.tenantId,pid,i,'Local caption '+i,i===3?'rejected':'pending']);
 return pid;
};
const due=async(s)=>pools.adminPool.query("update mock_publish_jobs set scheduled_at=now()-interval '1 second' where tenant_id=$1",[s.tenantId]);
const state=async(s)=>(await call(s,route(s))).data;

test('disabled by default; explicit bounded owner policy is audited; no external effects',async()=>{
 const s=await fresh();const p=await seed(s);
 assert.equal((await state(s)).policy,null);
 assert.equal((await call(s,route(s)+'/enqueue',{planId:p})).status,400);
 assert.equal((await policy(s,{dailyCap:0})).status,400);
 assert.equal((await policy(s,{startsAt:'2026-11-22T10:00:00'})).status,400);
 assert.equal((await policy(s)).status,200);
 const st=await state(s);assert.equal(st.simulated,true);assert.equal(st.policy.generation,1);
 assert.equal((await pools.adminPool.query('select count(*)::int n from tenant_publish_policy_audit where tenant_id=$1',[s.tenantId])).rows[0].n,1);
});

test('delegation queues pending items without fake human approval; rejection excluded; enqueue idempotent',async()=>{
 const s=await fresh(),p=await seed(s);await policy(s);
 assert.equal((await call(s,route(s)+'/enqueue',{planId:p})).data.queued,3);
 assert.equal((await call(s,route(s)+'/enqueue',{planId:p})).data.queued,0);
 assert.equal((await call(s,route(s)+'/run',{})).data.processed,0,'future is not due');
 const rows=(await pools.adminPool.query('select status,approved_by from plan_items where tenant_id=$1',[s.tenantId])).rows;
 assert.equal(rows.filter(x=>x.status==='pending').length,3);assert.ok(rows.every(x=>x.approved_by===null));
});

test('concurrent runners respect durable daily cap, produce one simulation per job, rerun is inert',async()=>{
 const s=await fresh(),p=await seed(s);await policy(s);await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 const runs=await Promise.all(Array.from({length:5},()=>call(s,route(s)+'/run',{})));
 assert.ok(runs.every(r=>r.status===200));assert.equal(runs.reduce((n,r)=>n+r.data.processed,0),2);
 const st=await state(s);assert.equal(st.jobs.filter(j=>j.status==='simulated').length,2);assert.equal(st.jobs.filter(j=>j.reason==='daily-cap').length,1);
 assert.equal((await call(s,route(s)+'/run',{})).data.processed,0);
});

test('edits and rejection invalidate exact queued snapshots',async()=>{
 const s=await fresh(),p=await seed(s);await policy(s);await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 await pools.adminPool.query("update plan_items set caption='Changed',version=version+1 where id=$1",[p+'-0']);
 await pools.adminPool.query("update plan_items set status='rejected' where id=$1",[p+'-1']);
 const out=await call(s,route(s)+'/run',{});assert.equal(out.data.processed,1);assert.equal(out.data.skipped,2);
 assert.equal((await state(s)).jobs.filter(j=>j.reason==='content-changed-or-rejected').length,2);
});

test('policy generation change and revocation invalidate queued jobs at execution time',async()=>{
 const s=await fresh(),p=await seed(s);await policy(s);await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 await policy(s,{dailyCap:3});
 const changed=await call(s,route(s)+'/run',{});assert.equal(changed.data.processed,0);assert.equal(changed.data.skipped,3);
 await call(s,route(s)+'/enqueue',{planId:p});await due(s);await policy(s,{enabled:false});
 const disabled=await call(s,route(s)+'/run',{});assert.equal(disabled.data.processed,0);assert.equal(disabled.data.skipped,3);
});

test('owner-only at API and SQL; unsigned, forged user, member and nonmember cannot authorize',async()=>{
 const s=await fresh(),b=await fresh(),c=await fresh();await seed(s);
 await pools.adminPool.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'member',array['settings','calendar'])",[s.tenantId,b.userId]);
 assert.equal((await call(b,route(s))).status,403);assert.equal((await call(c,route(s))).status,404);assert.equal((await call(null,route(s))).status,401);
 await assert.rejects(pools.appPool.query('select run_mock_publish_due()'),/live signed owner/);
 await assert.rejects(pools.appPool.query('select * from tenant_publish_policy'),/permission denied/);
 const ctx={tenantId:s.tenantId,userId:b.userId,sessionHash:tokenHash(b.token),tenantSig:await repo.issueTenantContext(b.token,s.tenantId)};
 await assert.rejects(withCtx(pools.appPool,ctx,c=>c.query('select run_mock_publish_due()')),/live signed owner/);
 await assert.rejects(withCtx(pools.appPool,{...ctx,userId:s.userId},c=>c.query('select run_mock_publish_due()')),/live signed owner/);
});

test('execution rechecks expiry, tenant isolation and session revocation',async()=>{
 const s=await fresh(),other=await fresh(),p=await seed(s);await policy(s);
 assert.equal((await call(other,route(other)+'/enqueue',{planId:p})).status,400,'other tenant has no authorization');
 await policy(other);
 assert.equal((await call(other,route(other)+'/enqueue',{planId:p})).status,404,'cross-tenant plan unavailable');
 await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 await pools.adminPool.query("update tenant_publish_policy set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where tenant_id=$1",[s.tenantId]);
 const expired=await call(s,route(s)+'/run',{});assert.equal(expired.data.processed,0);assert.equal(expired.data.skipped,3);
 const ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
 await pools.adminPool.query('update sessions set revoked_at=now() where token=$1',[tokenHash(s.token)]);
 await assert.rejects(withCtx(pools.appPool,ctx,c=>c.query('select run_mock_publish_due()')),/live signed owner/);
});

test('new policy generation cannot simulate the same item version twice',async()=>{
 const s=await fresh(),p=await seed(s);await policy(s,{dailyCap:10});await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 assert.equal((await call(s,route(s)+'/run',{})).data.processed,3);
 await policy(s,{dailyCap:10});await call(s,route(s)+'/enqueue',{planId:p});await due(s);
 const again=await call(s,route(s)+'/run',{});assert.equal(again.data.processed,0);assert.equal(again.data.skipped,3);
 assert.equal((await state(s)).jobs.filter(j=>j.reason==='already-simulated').length,3);
});
