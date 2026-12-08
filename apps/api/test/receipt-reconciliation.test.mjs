import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5903';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});
after(async()=>{await pools.stop();});
async function fresh(){const s=await repo.signup({email:`rc${++n}@x.test`,password:'test-only-password',businessName:'Receipts'});return {...s,ctx:{tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)}};}
const q=async(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0]?.r);
const DEST='+201012345678';
async function acceptedOp(s,key){
 const p=await q(s,'select prepare_outbound($1,$2,$3) as r',[key,DEST,{text:'fixture quote'}]);
 const c=await q(s,'select claim_outbound_local($1) as r',[p.id]);
 const a=await q(s,'select record_outbound_local($1,$2,$3,$4,$5) as r',[p.id,c.leaseToken,c.generation,'accepted','wamid.'+key]);
 assert.equal(a.state,'accepted');
 return p.id;
}
let rawN=0;
const ingest=(s,id,mid,status,recipient=DEST)=>q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,mid,recipient,status,'2026-11-23T00:00:00Z',{fixture:++rawN,status}]);
const row=async id=>(await pools.adminPool.query('select * from outbound_ledger where id=$1',[id])).rows[0];
const evidence=async id=>(await pools.adminPool.query('select * from outbound_receipt_evidence where outbound_id is not distinct from $1 order by id',[id])).rows;

test('delivery ladder applies upgrades and never downgrades on reorder',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'ladder');
 assert.equal((await ingest(s,id,'wamid.ladder','delivered')).state,'delivered');
 const dup=await ingest(s,id,'wamid.ladder','delivered');assert.equal(dup.verdict,'duplicate');assert.equal(dup.state,'delivered');
 const reorder=await ingest(s,id,'wamid.ladder','sent');assert.equal(reorder.verdict,'duplicate');assert.equal(reorder.state,'delivered');
 assert.equal((await ingest(s,id,'wamid.ladder','read')).state,'read');
 assert.equal((await row(id)).state,'read');
 const ev=await evidence(id);assert.deepEqual(ev.map(e=>e.verdict),['applied','duplicate','duplicate','applied']);
 assert.ok(ev.every(e=>e.raw_payload&&typeof e.raw_payload==='object'&&e.raw_payload.status),'raw fixture payload preserved durably');
 assert.equal(ev[0].raw_payload.status,'delivered');
});

test('failure after delivery evidence is a sticky conflict, not a downgrade',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'confl');
 await ingest(s,id,'wamid.confl','delivered');
 const r=await ingest(s,id,'wamid.confl','failed');
 assert.equal(r.verdict,'conflict');assert.equal(r.state,'delivered');assert.equal(r.sendAuthorized,false);
 const rr=await row(id);assert.equal(rr.state,'delivered');assert.equal(rr.hold_reason,'conflicting-receipts');
});

test('failure after acceptance fails the op; later delivery evidence supersedes with recorded conflict',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'failfirst');
 assert.equal((await ingest(s,id,'wamid.failfirst','failed')).state,'failed');
 assert.equal((await ingest(s,id,'wamid.failfirst','sent')).state,'failed');
 const r=await ingest(s,id,'wamid.failfirst','delivered');
 assert.equal(r.verdict,'conflict');assert.equal(r.state,'delivered');
 assert.equal((await row(id)).hold_reason,'failure-superseded-by-delivery-evidence');
});

test('unmatched or premature receipts are quarantined without mutating the operation',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'match');
 const wrong=await ingest(s,id,'wamid.other','delivered');
 assert.equal(wrong.verdict,'held');assert.equal(wrong.reason,'unmatched-message-or-recipient');
 const wrongRcpt=await ingest(s,id,'wamid.match','delivered','+201099999999');
 assert.equal(wrongRcpt.verdict,'held');
 assert.equal((await row(id)).state,'accepted');
 const p2=await q(s,'select prepare_outbound($1,$2,$3) as r',['early',DEST,{text:'fixture'}]);
 const early=await ingest(s,p2.id,'wamid.early','delivered');
 assert.equal(early.verdict,'held');assert.equal(early.reason,'no-acceptance-recorded');
 const qRows=await pools.adminPool.query('select count(*)::int c from outbound_receipt_evidence where outbound_id is null');
 assert.equal(qRows.rows[0].c,3);
});

test('receipt on unknown state is held and flags the operation for review',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'unk');
 await pools.adminPool.query("update outbound_ledger set state='unknown' where id=$1",[id]);
 const r=await ingest(s,id,'wamid.unk','delivered');
 assert.equal(r.verdict,'held');assert.equal(r.reason,'invalid-current-state');
 assert.equal((await row(id)).hold_reason,'receipt-on-unknown');
});

test('exact fixture replay is idempotent; malformed receipts rejected; evidence table is function-only',async()=>{
 const s=await fresh();const id=await acceptedOp(s,'idem');
 const raw={fixture:'same-payload'};
 const once=await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,'wamid.idem',DEST,'delivered','2026-11-23T00:00:00Z',raw]);
 assert.equal(once.verdict,'applied');
 const twice=await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,'wamid.idem',DEST,'delivered','2026-11-23T00:00:00Z',raw]);
 assert.equal(twice.verdict,'duplicate');
 assert.equal((await pools.adminPool.query('select count(*)::int c from outbound_receipt_evidence where outbound_id=$1',[id])).rows[0].c,1);
 assert.equal((await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,'bad id',DEST,'delivered','2026-11-23T00:00:00Z',{fixture:99}])).error,'invalid-receipt');
 assert.equal((await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,'wamid.idem',DEST,'read',null,{fixture:98}])).error,'invalid-receipt');
 assert.equal((await q(s,'select ingest_receipt_local($1,$2,$3,$4,$5,$6) as r',[id,'wamid.idem',DEST,'read','2026-11-23T00:00:00Z',{pad:'x'.repeat(17000)}])).error,'invalid-receipt');
 const cap=(await pools.adminPool.query('select raw_captured from outbound_receipt_evidence where outbound_id=$1 order by id desc limit 1',[id])).rows[0];
 assert.equal(cap.raw_captured,true);
 await assert.rejects(withCtx(pools.appPool,s.ctx,c=>c.query("insert into outbound_receipt_evidence(tenant_id,status,receipt_at,raw_hash,verdict) values($1,'sent',now(),'x','applied')",[s.tenantId])));
});
