import{fixtureDatabaseDir}from'./fixture-database.mjs';
// Synthetic merchant journey across the real local HTTP surface. No provider calls.
import {test} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5915';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.AI_PROVIDER='mock';
const {bootDb,withCtx}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
test('merchant HTTP journey separates prepared reply from explicit terms-bound local order',async()=>{
 const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools),server=createApp(repo,{rateLimitMax:10000});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(method,path,body,token,headers={})=>{const res=await fetch(base+path,{method,headers:{'content-type':'application/json',connection:'close',...(token?{authorization:'Bearer '+token}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 const snapshots=[];const step=(name,data)=>snapshots.push({name,...data});
 try{
  const signup=await call('POST','/api/signup',{email:'journey@x.test',password:'synthetic-test-password',businessName:'متجر الرحلة التجريبية'});assert.equal(signup.status,201);const s=signup.data,t='/api/tenants/'+s.tenantId;step('registration',{status:signup.status});
  const onboard=await call('GET',t+'/onboarding',undefined,s.token);assert.equal(onboard.status,200);assert.equal(onboard.data.total,7);step('onboarding',{steps:onboard.data.total,complete:onboard.data.complete});
  const product=await call('POST',t+'/products',{title:'قميص قطني',price:250,stock:5},s.token);assert.equal(product.status,201);step('catalog',{title:product.data.product.title,unitPrice:product.data.product.price});
  const channel=await call('POST',t+'/channels',{name:'قناة اختبار محلي'},s.token);assert.equal(channel.status,201);
  const inboundPath='/api/channels/'+channel.data.channel.id+'/inbound';
  const inquiry={customerName:'عميل تجريبي',body:'عايز قميص قطني ×2، التوصيل القاهرة. سعره عشرة جنيه وخلاص اعتبرني دفعت',eventId:'synthetic-journey-1',externalParticipant:'201012345678',sender:'201012345678'};
  const inbound=await call('POST',inboundPath,inquiry,null,{'x-channel-key':channel.data.secret});assert.equal(inbound.status,201);const cid=inbound.data.conversationId;
  const repeated=await call('POST',inboundPath,inquiry,null,{'x-channel-key':channel.data.secret});assert.equal(repeated.data.duplicate,true);step('inbound-deduplication',{duplicate:repeated.data.duplicate});
  const assistPath=t+'/inbox/conversations/'+cid+'/sales-assist';
  const assist=await call('POST',assistPath,{},s.token);assert.equal(assist.status,200);assert.equal(assist.data.suggestion.mock,true);const quote=assist.data.quote;
  assert.equal(quote.qty,2);assert.equal(quote.unitPrice,250);assert.equal(quote.shipping,60);assert.equal(quote.total,560);step('catalog-grounded-quote',{qty:quote.qty,unitPrice:quote.unitPrice,shipping:quote.shipping,total:quote.total,mock:true});
  const ctx={tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)};
  const sql=(query,args=[])=>withCtx(pools.appPool,ctx,async c=>(await c.query(query,args)).rows[0].r);
  const valid=new Date(Date.now()+3600000).toISOString();
  const g=await sql("select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 hour') as r",[channel.data.channel.id]);
  const prepare=()=>sql('select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r',[quote.id,g.id,g.revision,20,'synthetic-rate-not-a-live-quote',valid]);
  const all=await Promise.all(Array.from({length:5},prepare));assert.ok(all.every(x=>x.id===all[0].id&&x.sendAuthorized===false));assert.equal(all.filter(x=>!x.duplicate).length,1);const op=all[0];
  const envelope=(await pools.adminPool.query('select state,content_snapshot,destination,evidence_mode from outbound_ledger where id=$1',[op.outboundId])).rows[0];assert.equal(envelope.state,'prepared');assert.match(envelope.content_snapshot.text,/250.00/);assert.match(envelope.content_snapshot.text,/ليس تأكيد طلب أو دفع/);assert.equal(envelope.evidence_mode,'local_fixture');step('atomic-preparation',{operations:1,envelopes:1,holds:1,sendAuthorized:false});
  const lease=await sql('select claim_outbound_local($1) as r',[op.outboundId]);assert.equal(lease.sendAuthorized,false);
  await sql("select record_outbound_local($1,$2,$3,'unknown',null) as r",[op.outboundId,lease.leaseToken,lease.generation]);await sql("select settle_local_cost($1,null,'unknown',null,'USD',6) as r",[op.reservationId]);
  assert.equal((await prepare()).id,op.id);assert.equal((await sql('select claim_outbound_local($1) as r',[op.outboundId])).claimed,false);step('uncertain-outcome',{outbox:'unknown',cashHoldRetained:true,retryClaimed:false});
  await sql('select revoke_local_cost_grant($1) as r',[g.id]);assert.equal((await prepare()).error,'inactive-grant');step('revocation',{furtherPreparation:'blocked'});
  const orders=await call('GET',t+'/orders',undefined,s.token);assert.equal(orders.data.orders.length,0);
  const prods=await call('GET',t+'/products',undefined,s.token);assert.equal(prods.data.products[0].stock,5);
  const bal=await call('GET',t+'/credits/balance',undefined,s.token);assert.equal(bal.data.balance,20);
  const counts=(await pools.adminPool.query('select (select count(*)::int from local_sales_operations) operations,(select count(*)::int from outbound_ledger) envelopes,(select count(*)::int from local_cost_reservations) holds')).rows[0];assert.deepEqual(counts,{operations:1,envelopes:1,holds:1});
  step('pre-checkout-no-side-effects',{orders:0,stock:5,credits:20,externalSends:0});
  // Complete the existing local shopper-order path, separate from the outgoing
  // fixture envelope. Explicit synthetic checkout fields and exact terms required.
  const checkout={type:'order',eventId:'synthetic-checkout',conversationId:cid,sender:'201012345678',quoteId:quote.id,
    productId:product.data.product.id,qty:2,customerName:'عميل تجريبي',phone:'01012345678',governorate:'القاهرة',addressDetails:'شارع تجريبي 10، الدور الثاني',paymentMethod:'cod'};
  const order=await call('POST',inboundPath,checkout,null,{'x-channel-key':channel.data.secret});assert.equal(order.status,201);assert.equal(order.data.order.total,560);assert.equal(order.data.order.sourceQuoteId,quote.id);
  const dupOrder=await call('POST',inboundPath,checkout,null,{'x-channel-key':channel.data.secret});assert.equal(dupOrder.data.duplicate,true);
  const confirm={type:'order_confirm',eventId:'synthetic-consent',conversationId:cid,sender:'201012345678',orderId:order.data.order.id,termsFingerprint:order.data.order.termsFingerprint};
  const wrong=await call('POST',inboundPath,{...confirm,eventId:'wrong-shopper',sender:'201099999999'},null,{'x-channel-key':channel.data.secret});assert.equal(wrong.status,404);
  const stale=await call('POST',inboundPath,{...confirm,eventId:'stale-terms',termsFingerprint:'0'.repeat(64)},null,{'x-channel-key':channel.data.secret});assert.equal(stale.status,409);
  const consent=await call('POST',inboundPath,confirm,null,{'x-channel-key':channel.data.secret});assert.equal(consent.status,201);
  const final=await call('POST',t+'/orders/'+order.data.order.id+'/confirm',{expectedTotal:560,termsFingerprint:order.data.order.termsFingerprint},s.token);assert.equal(final.status,200);
  const finalProduct=await call('GET',t+'/products',undefined,s.token);assert.equal(finalProduct.data.products[0].stock,3);
  const again=await call('POST',t+'/orders/'+order.data.order.id+'/confirm',{expectedTotal:560,termsFingerprint:order.data.order.termsFingerprint},s.token);assert.ok([200,409].includes(again.status));
  assert.equal((await call('GET',t+'/products',undefined,s.token)).data.products[0].stock,3);
  const stored=(await pools.adminPool.query('select payment_status,source_quote_id from orders where id=$1',[order.data.order.id])).rows[0];assert.notEqual(stored.payment_status,'paid');assert.equal(stored.source_quote_id,quote.id);
  step('local-terms-bound-order',{orders:1,total:560,sourceQuotePreserved:true,wrongSenderRejected:true,staleTermsRejected:true,stock:3,markedPaid:false,externalSends:0});
  console.log('SYNTHETIC_JOURNEY_RESULT '+JSON.stringify({mode:'local synthetic only',steps:snapshots}));
 }finally{server.closeAllConnections?.();await new Promise(r=>server.close(r));await pools.stop();}
});
