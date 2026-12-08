import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5497';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});after(async()=>pools.stop());
const q=(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0].r);
async function scene(){
 const s=await repo.signup({email:`gate${++n}@x.test`,password:'test-only-password',businessName:'Gate'});
 s.ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
 const user=await repo.userByToken(s.token);user._sessionHash=tokenHash(s.token);user.sigTenant=s.tenantId;user.tenantSig=s.ctx.tenantSig;
 await repo.addProduct(user,s.tenantId,{title:'قميص',price:100,stock:5});
 const ch=await repo.createChannel(user,s.tenantId,{name:'Fixture'});
 const ctx=await repo.channelKeyContext(ch.channel.id,ch.secret);
 const inbound=await repo.channelInbound(ch.channel.id,{customerName:'Fixture',body:'عايز قميص ×2',eventId:'synthetic-event',externalParticipant:'201012345678',sender:'201012345678'},ctx);
 const assist=await repo.salesAssist(user,s.tenantId,inbound.conversationId);
 const grant=await q(s,"select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r",[ch.channel.id]);
 return {s,quote:assist.quote,grant,ch};
}
const prep=x=>q(x.s,'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r',[x.quote.id,x.grant.id,x.grant.revision,'30','fixture-rate','2026-12-22T00:00:00Z']);
const gate=(s,id)=>q(s,'select dispatch_gate_local($1) as r',[id]);

test('fresh prepared operation passes the gate and the pass is audited',async()=>{
 const x=await scene();const op=await prep(x);
 const g=await gate(x.s,op.id);
 assert.equal(g.eligible,true);assert.deepEqual(g.reasons,[]);assert.equal(g.sendAuthorized,false);assert.equal(g.localFixture,true);
 const ev=(await pools.adminPool.query("select event from local_cost_events where tenant_id=$1 and event like 'dispatch-gate%' order by id desc limit 1",[x.s.tenantId])).rows[0];
 assert.equal(ev.event,'dispatch-gate-passed');
});

test('revocation, revision change, claimed outbound and stale rate each fail with named reasons',async()=>{
 const x=await scene();const op=await prep(x);
 await q(x.s,'select revoke_local_cost_grant($1) as r',[x.grant.id]);
 let g=await gate(x.s,op.id);assert.equal(g.eligible,false);assert.ok(g.reasons.includes('grant-revoked'));
 const y=await scene();const opy=await prep(y);
 await pools.adminPool.query('update local_cost_grants set revision=revision+1 where id=$1',[y.grant.id]);
 g=await gate(y.s,opy.id);assert.ok(g.reasons.includes('grant-revision-changed'));
 const z=await scene();const opz=await prep(z);
 await q(z.s,'select claim_outbound_local($1) as r',[opz.outboundId]);
 g=await gate(z.s,opz.id);assert.ok(g.reasons.includes('outbound-not-prepared'));
 const w=await scene();const opw=await prep(w);
 await pools.adminPool.query("update local_cost_reservations set rate_valid_until=clock_timestamp()-interval '1 second' where id=$1",[opw.reservationId]);
 g=await gate(w.s,opw.id);assert.ok(g.reasons.includes('rate-stale'));
});

test('released/settled reservation and held outbound fail; cross-tenant is not-found',async()=>{
 const x=await scene();const op=await prep(x);
 await pools.adminPool.query("update local_cost_reservations set state='released' where id=$1",[op.reservationId]);
 let g=await gate(x.s,op.id);assert.ok(g.reasons.includes('reservation-not-held'));
 const y=await scene();const opy=await prep(y);
 await pools.adminPool.query("update outbound_ledger set hold_reason='conflicting-receipts' where id=$1",[opy.outboundId]);
 g=await gate(y.s,opy.id);assert.ok(g.reasons.includes('outbound-held'));
 assert.equal((await gate(y.s,op.id)).error,'not-found');
 assert.equal((await gate(y.s,999999)).error,'not-found');
});
