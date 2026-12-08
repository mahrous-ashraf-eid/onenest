import{fixtureDatabaseDir}from'./fixture-database.mjs';
// Round 60: owner/member order details read — exact stored consent, payment and provenance.
// Local synthetic data only; no provider calls, no external effects.
import {test} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5498';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');

test('order details expose exact stored consent, payment state and provenance, nothing more',async()=>{
 const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools),server=createApp(repo,{rateLimitMax:10000});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(method,path,body,token,headers={})=>{const res=await fetch(base+path,{method,headers:{'content-type':'application/json',connection:'close',...(token?{authorization:'Bearer '+token}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json().catch(()=>null)};};
 try{
  const signup=await call('POST','/api/signup',{email:'details@x.test',password:'synthetic-test-password',businessName:'متجر التفاصيل'});assert.equal(signup.status,201);
  const s=signup.data,t='/api/tenants/'+s.tenantId;
  const other=await call('POST','/api/signup',{email:'other@x.test',password:'synthetic-test-password',businessName:'متجر آخر'});assert.equal(other.status,201);
  const product=await call('POST',t+'/products',{title:'قميص قطني',price:250,stock:5},s.token);assert.equal(product.status,201);
  const pid=product.data.product.id;

  // Manual quick order (summary state, COD, no shopper consent step)
  const manual=await call('POST',t+'/orders',{productId:pid,qty:2,customerName:'منى',phone:'01055544433',governorate:'القاهرة',addressDetails:'شارع تجريبي 10',landmark:'بجوار المسجد',notes:'الاتصال قبل التسليم',paymentMethod:'cod',draftId:'d-details-1'},s.token);
  assert.equal(manual.status,201);const mo=manual.data.order;assert.equal(mo.status,'summary');assert.equal(mo.total,560);
  const det=await call('GET',t+'/orders/'+mo.id+'/details',undefined,s.token);
  assert.equal(det.status,200);assert.equal(det.data.localOnly,true);const d=det.data.order;
  assert.equal(d.id,mo.id);assert.equal(d.productTitle,'قميص قطني');assert.equal(d.productId,pid);
  assert.equal(d.qty,2);assert.equal(d.unitPrice,250);assert.equal(d.shipping,60);assert.equal(d.total,560);
  assert.equal(d.status,'summary');assert.equal(d.customerName,'منى');assert.equal(d.phone,'01055544433');assert.equal(d.governorate,'القاهرة');
  assert.equal(d.addressDetails,'شارع تجريبي 10');assert.equal(d.landmark,'بجوار المسجد');assert.equal(d.notes,'الاتصال قبل التسليم');
  assert.equal(d.paymentMethod,'cod');assert.equal(d.paymentStatus,'unpaid');assert.equal(d.paymentReference,null);assert.equal(d.paymentVerifiedAt,null);
  assert.equal(d.customerConfirmedAt,null);assert.equal(d.shopperHandle,null);
  assert.equal(d.sourceChannelId,null);assert.equal(d.sourceConversationId,null);assert.equal(d.sourceQuoteId,null);
  assert.equal(typeof d.termsFingerprint,'string');assert.equal(typeof d.createdAt,'string');assert.equal(typeof d.summaryAt,'string');
  assert.equal(d.unpaidOverrideAt,null);

  // Boundaries: method, auth, tenant isolation, unknown and malformed ids
  assert.equal((await call('POST',t+'/orders/'+mo.id+'/details',{},s.token)).status,405);
  assert.equal((await call('GET',t+'/orders/'+mo.id+'/details')).status,401);
  assert.equal((await call('GET',t+'/orders/'+mo.id+'/details',undefined,other.data.token)).status,404);
  assert.equal((await call('GET',t+'/orders/ord_'+'0'.repeat(18)+'/details',undefined,s.token)).status,404);
  assert.equal((await call('GET',t+'/orders/not-an-order/details',undefined,s.token)).status,404);
  assert.equal((await call('GET',t+'/orders/'+encodeURIComponent('ord_".--')+'/details',undefined,s.token)).status,404);

  // Owner confirm: consent stays explicitly absent for a manual order, payment stays unpaid
  const conf=await call('POST',t+'/orders/'+mo.id+'/confirm',{expectedTotal:560,termsFingerprint:mo.termsFingerprint},s.token);
  assert.equal(conf.status,200);
  const det2=(await call('GET',t+'/orders/'+mo.id+'/details',undefined,s.token)).data.order;
  assert.equal(det2.status,'confirmed');assert.equal(det2.customerConfirmedAt,null);assert.equal(det2.paymentStatus,'unpaid');

  // Channel order with quote provenance and exact shopper consent
  const channel=await call('POST',t+'/channels',{name:'قناة التفاصيل'},s.token);assert.equal(channel.status,201);
  const inboundPath='/api/channels/'+channel.data.channel.id+'/inbound';
  const inquiry={customerName:'عميل القناة',body:'عايز قميص قطني ×1، التوصيل القاهرة',eventId:'details-inquiry',externalParticipant:'201012345678',sender:'201012345678'};
  const inbound=await call('POST',inboundPath,inquiry,null,{'x-channel-key':channel.data.secret});assert.equal(inbound.status,201);
  const cid=inbound.data.conversationId;
  const assist=await call('POST',t+'/inbox/conversations/'+cid+'/sales-assist',{},s.token);assert.equal(assist.status,200);const quote=assist.data.quote;assert.ok(quote);
  const checkout={type:'order',eventId:'details-checkout',conversationId:cid,sender:'201012345678',quoteId:quote.id,productId:pid,qty:1,customerName:'عميل القناة',phone:'01012345678',governorate:'القاهرة',addressDetails:'عنوان القناة 1',paymentMethod:'cod'};
  const order=await call('POST',inboundPath,checkout,null,{'x-channel-key':channel.data.secret});assert.equal(order.status,201);
  const co=order.data.order;
  const consent=await call('POST',inboundPath,{type:'order_confirm',eventId:'details-consent',conversationId:cid,sender:'201012345678',orderId:co.id,termsFingerprint:co.termsFingerprint},null,{'x-channel-key':channel.data.secret});
  assert.equal(consent.status,201);
  const det3=(await call('GET',t+'/orders/'+co.id+'/details',undefined,s.token)).data.order;
  assert.equal(det3.status,'customer_confirmed');
  assert.ok(det3.customerConfirmedAt&&Number.isFinite(Date.parse(det3.customerConfirmedAt)),'consent time recorded');
  assert.equal(det3.shopperHandle,'201012345678');
  assert.equal(det3.sourceChannelId,channel.data.channel.id);assert.equal(det3.sourceConversationId,cid);assert.equal(det3.sourceQuoteId,quote.id);
  assert.equal(det3.paymentStatus,'unpaid');
  // consent alone never deducts stock and never marks paid
  const prods=await call('GET',t+'/products',undefined,s.token);assert.equal(prods.data.products[0].stock,3);
 }finally{server.closeAllConnections?.();await new Promise(r=>server.close(r));await pools.stop();}
});
