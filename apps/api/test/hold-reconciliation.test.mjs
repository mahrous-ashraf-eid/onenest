import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5494';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});
after(async()=>{await pools.stop();});
async function fresh(){const s=await repo.signup({email:`hr${++n}@x.test`,password:'test-only-password',businessName:'HoldRec'});return {...s,ctx:{tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)}};}
const q=async(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0]?.r);
const DEST='+201012345678';
async function conflictedOp(s,key){
 const p=await q(s,'select prepare_outbound($1,$2,$3) as r',[key,DEST,{text:'fixture'}]);
 const c=await q(s,'select claim_outbound_local($1) as r',[p.id]);
 await q(s,'select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.'+key]);
 await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[p.id,'wamid.'+key,DEST,'delivered','2026-11-23T00:00:00Z',{f:key+'1'}]);
 await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[p.id,'wamid.'+key,DEST,'failed','2026-11-23T00:01:00Z',{f:key+'2'}]);
 return p.id;
}
const reconcile=(s,id,decision,note)=>q(s,'select reconcile_hold_local($1,$2,$3) as r',[id,decision,note]);
const row=async id=>(await pools.adminPool.query('select * from outbound_ledger where id=$1',[id])).rows[0];

test('release clears hold, keeps state, audits actor note and evidence count',async()=>{
 const s=await fresh();const id=await conflictedOp(s,'rel');
 assert.equal((await row(id)).hold_reason,'conflicting-receipts');
 const r=await reconcile(s,id,'release','Provider console shows delivered; failure callback was duplicate');
 assert.equal(r.state,'delivered');assert.equal(r.decision,'release');assert.equal(r.conflictingEvidence,1);
 assert.equal(r.budgetReleased,false);assert.equal(r.sendAuthorized,false);
 const rr=await row(id);assert.equal(rr.state,'delivered');assert.equal(rr.hold_reason,null);
 const d=(await pools.adminPool.query('select * from outbound_reconciliation_decisions where outbound_id=$1',[id])).rows[0];
 assert.equal(d.decision,'release');assert.equal(d.evidence_count,1);assert.equal(d.actor,s.userId);assert.ok(d.note.length>10);
});

test('fail decision downgrades with audit event and bumps generation',async()=>{
 const s=await fresh();const id=await conflictedOp(s,'fai');
 const g=(await row(id)).generation;
 const r=await reconcile(s,id,'fail','Merchant confirms the message never arrived');
 assert.equal(r.state,'failed');assert.equal(r.budgetReleased,false);
 const rr=await row(id);assert.equal(rr.state,'failed');assert.equal(rr.hold_reason,null);assert.equal(rr.generation,g+1);
 const ev=(await pools.adminPool.query("select * from outbound_ledger_events where outbound_id=$1 and to_state='failed'",[id])).rows[0];
 assert.ok(ev);
});

test('decision requires an existing hold, a rationale and a valid target',async()=>{
 const s=await fresh();const id=await conflictedOp(s,'val');
 assert.equal((await reconcile(s,id,'release','ok first')).decision,'release');
 assert.equal((await reconcile(s,id,'release','again')).error,'no-hold');
 assert.equal((await reconcile(s,id,'bogus','whatever')).error,'invalid-decision');
 const id2=await conflictedOp(s,'val2');
 assert.equal((await reconcile(s,id2,'release','no')).error,'invalid-decision');
 assert.equal((await reconcile(s,999999,'release','missing')).error,'not-found');
});

test('decision log is append-only and function-only for the app role',async()=>{
 const s=await fresh();const id=await conflictedOp(s,'log');
 await reconcile(s,id,'release','reviewed and resolved');
 await assert.rejects(withCtx(pools.appPool,s.ctx,c=>c.query("insert into outbound_reconciliation_decisions(tenant_id,outbound_id,decision,note,evidence_count,actor) values($1,$2,'release','x',0,'y')",[s.tenantId,id])));
 await assert.rejects(withCtx(pools.appPool,s.ctx,c=>c.query("update outbound_reconciliation_decisions set note='changed' where outbound_id=$1",[id])));
 const other=await fresh();
 assert.equal((await reconcile(other,id,'release','cross tenant')).error,'not-found');
});

test('release clears a hold on a cancelled operation; fail stays rejected',async()=>{
 const s=await fresh();
 const p=await q(s,'select prepare_outbound($1,$2,$3) as r',['cx',DEST,{text:'fixture'}]);
 const c=await q(s,'select claim_outbound_local($1) as r',[p.id]);
 await q(s,'select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.cx']);
 await pools.adminPool.query("update outbound_ledger set state='cancelled' where id=$1",[p.id]);
 const ing=await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[p.id,'wamid.cx',DEST,'delivered','2026-11-23T00:00:00Z',{f:'cx1'}]);
 assert.equal(ing.verdict,'held');
 assert.equal((await row(p.id)).hold_reason,'receipt-on-cancelled');
 assert.equal((await reconcile(s,p.id,'fail','cannot fail cancelled')).error,'invalid-state');
 const rel=await reconcile(s,p.id,'release','cancelled before send; receipt is stray fixture evidence');
 assert.equal(rel.decision,'release');assert.equal(rel.state,'cancelled');
 assert.equal((await row(p.id)).hold_reason,null);
});
