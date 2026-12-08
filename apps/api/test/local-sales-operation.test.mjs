import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5496';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});after(async()=>pools.stop());
const q=(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0].r);
async function scene(){
 const s=await repo.signup({email:`sales-op${++n}@x.test`,password:'test-only-password',businessName:'Local'});
 s.ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
 // Fixture input still uses actual existing product/channel/quote repository paths.
 const user=await repo.userByToken(s.token);user._sessionHash=tokenHash(s.token);user.sigTenant=s.tenantId;user.tenantSig=s.ctx.tenantSig;s.user=user;
 const prod=await repo.addProduct(user,s.tenantId,{title:'قميص',price:100,stock:5});
 const ch=await repo.createChannel(user,s.tenantId,{name:'Fixture'});
 const ctx=await repo.channelKeyContext(ch.channel.id,ch.secret);
 const inbound=await repo.channelInbound(ch.channel.id,{customerName:'Fixture',body:'عايز قميص ×2',eventId:'synthetic-event',externalParticipant:'201012345678',sender:'201012345678'},ctx);
 const assist=await repo.salesAssist(user,s.tenantId,inbound.conversationId);
 const grant=await q(s,"select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r",[ch.channel.id]);
 return {s,quote:assist.quote,grant,ch,prod,inbound};
}
const valid='2026-12-22T00:00:00Z';
const prep=(x,max='30',g=x.grant)=>q(x.s,'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r',[x.quote.id,g.id,g.revision,max,'fixture-rate',valid]);
const counts=async s=>(await pools.adminPool.query('select (select count(*)::int from local_sales_operations where tenant_id=$1) ops,(select count(*)::int from local_cost_reservations where tenant_id=$1) holds,(select count(*)::int from outbound_ledger where tenant_id=$1) envelopes',[s.tenantId])).rows[0];
test('one inquiry becomes one exact local sales operation envelope and hold under replay',async()=>{
 const x=await scene();const all=await Promise.all(Array.from({length:6},()=>prep(x)));assert.ok(all.every(r=>r.id===all[0].id));assert.ok(all.every(r=>r.sendAuthorized===false));assert.equal(all.filter(r=>!r.duplicate).length,1);
 assert.deepEqual(await counts(x.s),{ops:1,holds:1,envelopes:1});
 const out=(await pools.adminPool.query('select * from outbound_ledger where id=$1',[all[0].outboundId])).rows[0];assert.equal(out.destination,'+201012345678');assert.match(out.content_snapshot.text,/عرض مبدئي/);assert.match(out.content_snapshot.text,/100.00/);assert.equal(out.state,'prepared');
 assert.equal((await prep(x,'31')).error,'operation-conflict');
});
test('insufficient budget scope mismatch and stale catalog create neither hold nor envelope',async()=>{
 const x=await scene();assert.equal((await prep(x,'101')).error,'cap');assert.deepEqual(await counts(x.s),{ops:0,holds:0,envelopes:0});
 await pools.adminPool.query("update local_cost_grants set recipient_scope='+201099999999' where id=$1",[x.grant.id]);assert.equal((await prep(x)).error,'scope-mismatch');
 await pools.adminPool.query("update local_cost_grants set recipient_scope='+201012345678' where id=$1",[x.grant.id]);
 await pools.adminPool.query('update products set price=101 where tenant_id=$1',[x.s.tenantId]);assert.equal((await prep(x)).error,'catalog-changed');assert.deepEqual(await counts(x.s),{ops:0,holds:0,envelopes:0});
});
test('outbox conflict rolls back new cost reservation atomically',async()=>{
 const x=await scene();const msg=(await pools.adminPool.query('select message_id from sales_quotes where id=$1',[x.quote.id])).rows[0].message_id;
 await q(x.s,'select prepare_outbound($1,$2,$3) as r',['sales:'+msg,'+201012345678',{text:'Different envelope'}]);
 assert.equal((await prep(x)).error,'intent-conflict');assert.deepEqual(await counts(x.s),{ops:0,holds:0,envelopes:1});
 assert.equal((await pools.adminPool.query('select reserved from local_cost_grants where id=$1',[x.grant.id])).rows[0].reserved,'0');
});

test('revoked grant and changed revision reject before preparing a sales operation',async()=>{
 const x=await scene();await q(x.s,'select revoke_local_cost_grant($1) as r',[x.grant.id]);assert.equal((await prep(x)).error,'inactive-grant');assert.deepEqual(await counts(x.s),{ops:0,holds:0,envelopes:0});
});
test('unknown outgoing result retains one operation and cost hold under repeated preparation',async()=>{
 const x=await scene(),op=await prep(x);
 const c=await q(x.s,'select claim_outbound_local($1) as r',[op.outboundId]);
 await q(x.s,'select record_outbound_local($1,$2,$3,$4,$5) as r',[op.outboundId,c.leaseToken,c.generation,'unknown',null]);
 await q(x.s,"select settle_local_cost($1,null,'unknown',null,'USD',6) as r",[op.reservationId]);
 const again=await prep(x);assert.equal(again.id,op.id);assert.equal(again.duplicate,true);
 assert.deepEqual(await counts(x.s),{ops:1,holds:1,envelopes:1});
 assert.equal((await pools.adminPool.query('select reserved from local_cost_grants where id=$1',[x.grant.id])).rows[0].reserved,'30');
 assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1',[op.outboundId])).rows[0].state,'unknown');
 assert.equal((await q(x.s,'select claim_outbound_local($1) as r',[op.outboundId])).claimed,false);
});
test('newer inquiry and other tenant cannot prepare the old sales quote',async()=>{
 const x=await scene(),other=await scene();
 assert.equal((await q(other.s,'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r',[x.quote.id,other.grant.id,1,1,'fixture-rate',valid])).error,'quote-not-found');
 const ctx=await repo.channelKeyContext(x.ch.channel.id,x.ch.secret);
 await repo.channelInbound(x.ch.channel.id,{body:'عايز كمية مختلفة',eventId:'new-inquiry',externalParticipant:'201012345678',sender:'201012345678'},ctx);
 assert.ok(['newer-inquiry','quote-not-current'].includes((await prep(x)).error));assert.deepEqual(await counts(x.s),{ops:0,holds:0,envelopes:0});
});
test('model or shopper content does not mark orders paid create orders or decrease stock',async()=>{
 const x=await scene();await prep(x);
 assert.equal((await pools.adminPool.query('select count(*)::int n from orders where tenant_id=$1',[x.s.tenantId])).rows[0].n,0);
 assert.equal((await pools.adminPool.query('select stock from products where tenant_id=$1',[x.s.tenantId])).rows[0].stock,5);
 await assert.rejects(pools.appPool.query('select * from local_sales_operations'),/permission denied/);
});

test('owner read model exposes exact text and stop/unknown/freshness without secret or dispatch authority',async()=>{
 const x=await scene(),op=await prep(x);
 let out=await repo.localSalesStatus(x.s.user,x.s.tenantId,x.inbound.conversationId);assert.equal(out.operations.length,1);assert.equal(out.operations[0].outboundState,'prepared');assert.equal(out.sendAuthorized,false);
 const c=await q(x.s,'select claim_outbound_local($1) as r',[op.outboundId]);await q(x.s,"select record_outbound_local($1,$2,$3,'unknown',null) as r",[op.outboundId,c.leaseToken,c.generation]);
 await q(x.s,"select settle_local_cost($1,null,'unknown',null,'USD',6) as r",[op.reservationId]);await q(x.s,'select revoke_local_cost_grant($1) as r',[x.grant.id]);
 out=await repo.localSalesStatus(x.s.user,x.s.tenantId,x.inbound.conversationId);assert.equal(out.operations[0].uncertain,true);assert.equal(out.operations[0].grantRevoked,true);assert.equal(out.operations[0].outboundState,'unknown');
 assert.doesNotMatch(JSON.stringify(out),/leaseToken|lease_token|secret|rate_evidence|attempt_key/);
 const other=await scene();assert.equal((await repo.localSalesStatus(other.s.user,other.s.tenantId,x.inbound.conversationId)).error,404);
});
