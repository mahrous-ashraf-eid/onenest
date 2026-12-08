import{fixtureDatabaseDir}from'./fixture-database.mjs';import{test}from'node:test';import assert from'node:assert/strict';process.env.PG_PORT='5724';process.env.PG_DATA_DIR=fixtureDatabaseDir();const{bootDb,withCtx}=await import('../src/db.mjs');const{Repo,tokenHash}=await import('../src/repo.mjs');const{dispatchLocalOperation}=await import('../src/workers/local-dispatch.mjs');let pools,repo,n=0;const q=(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0]?.r);
async function scene() {
  const s = await repo.signup({ email: `disp${++n}@x.test`, password: 'test-only-password', businessName: 'Disp' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-event', externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  const grant = await q(s, "select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", [ch.channel.id]);
  return { s, quote: assist.quote, grant, ch };
}
const prep = (x) => q(x.s, 'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r', [x.quote.id, x.grant.id, x.grant.revision, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
const worker = (s, operationId, sendFn) => dispatchLocalOperation({ query: (sql, args) => q(s, sql, args), operationId, sendFn });
for(const fault of ['throw','error','null','wrong-state'])test('post-adapter record '+fault+' reports call happened with unknown persistence and never retries',async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);try{const x=await scene(),op=await prep(x);let calls=0;const run=()=>dispatchLocalOperation({query:async(sql,args)=>{if(sql.includes('record_outbound_local')){if(fault==='throw')throw Error('synthetic database failure');return fault==='null'?null:fault==='error'?{error:'synthetic-record-failure'}:{state:'rejected'};}return q(x.s,sql,args);},operationId:op.id,sendFn:async()=>{calls++;return{state:'accepted',providerMessageId:'fixture-mid'};}});const result=await run();assert.equal(calls,1);assert.equal(result.dispatched,true);assert.equal(result.outcome,'unknown');assert.equal(result.stage,'record');assert.equal(result.retrySafe,false);assert.equal(result.persistenceVerified,false);assert.equal((await run()).dispatched,false);assert.equal(calls,1);const row=(await pools.adminPool.query('select state from local_cost_reservations where id=$1',[op.reservationId])).rows[0];assert.equal(row.state,'held');}finally{await pools.stop();}});
