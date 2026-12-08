import{fixtureDatabaseDir}from'./fixture-database.mjs';
// Fresh merchant acceptance across catalog158-169 and existing exact-consent checkout.
// Only local HTTP and a fresh synthetic database, no external network/provider effects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCatalogCsv} from '../src/catalog-csv.mjs';
process.env.PG_PORT='5579';
process.env.PG_DATA_DIR=fixtureDatabaseDir();
process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');
const {Repo}=await import('../src/repo.mjs');
const {createApp}=await import('../src/server.mjs');

test('fresh merchant import/edit/export reaches exact-consent sale, alert and safe restock without rewriting snapshots',async()=>{
 const pools=await bootDb({fresh:true,owner:true});
 const app=createApp(new Repo(pools),{rateLimitMax:10000});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.address().port;
 const call=async(method,path,body,token,headers={})=>{
  const r=await fetch(base+path,{method,headers:{'content-type':'application/json',connection:'close',...(token?{authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,...await r.json()};
 };
 const register=email=>call('POST','/api/signup',{email,password:'synthetic-password-171',businessName:'متجر رحلة محلية'});
 try{
  const s=await register('fresh171@synthetic.test');assert.equal(s.status,201);
  const other=await register('other171@synthetic.test');
  const t='/api/tenants/'+s.tenantId,ot='/api/tenants/'+other.tenantId;
  const own=(method,path,body)=>call(method,t+path,body,s.token);
  const products=async()=>(await own('GET','/products')).products;
  assert.deepEqual(await products(),[]);
  const csv='title,price,stock,lowStockThreshold\r\nقميص أولي,250.00,5,2\r\n';
  const preview=await own('POST','/catalog-import/preview',{csv});assert.equal(preview.status,200);
  assert.equal((await products()).length,0,'review is not a catalog write');
  const imported=await own('POST','/catalog-import/commit',{importId:preview.importId});assert.equal(imported.created,1);
  assert.equal((await own('POST','/catalog-import/commit',{importId:preview.importId})).created,1);
  let [g]=await products();assert.equal((await products()).length,1);
  const ob=await own('GET','/onboarding');
  for(const key of ['first_product','stock_alert'])assert.equal(ob.steps.find(x=>x.key===key).done,true);
  assert.equal((await own('GET','/stock/alerts')).unread,0);
  const service=await own('POST','/products',{title:'جلسة تجريبية',kind:'service',durationMinutes:30,price:90});assert.equal(service.status,201);
  const channel=await own('POST','/channels',{name:'قناة fixture محلية'});assert.equal(channel.status,201);
  const ip='/api/channels/'+channel.channel.id+'/inbound',key={'x-channel-key':channel.secret};
  const inbound=async(body,eventId)=>call('POST',ip,{customerName:'عميل تجريبي',body,eventId,externalParticipant:'201012345678',sender:'201012345678'},undefined,key);
  const first=await inbound('عايز قميص أولي ×2، التوصيل القاهرة','first171');assert.equal(first.status,201);
  const assist=cid=>own('POST','/inbox/conversations/'+cid+'/sales-assist',{});
  const old=(await assist(first.conversationId)).quote;assert.equal(old.unitPrice,250);
  const expected={title:g.title,price:g.price,stock:g.stock};
  const patch={title:'قميص قطني مميز',price:275.5,stock:4,expected};
  const changed=await own('PATCH','/products/'+g.id,patch);assert.equal(changed.status,200);
  assert.equal((await own('PATCH','/products/'+g.id,{...patch,price:1})).status,409);
  assert.equal((await call('PATCH',t+'/products/'+g.id,{price:1},other.token)).status,404);
  assert.equal((await call('GET',t+'/catalog-import/export',undefined,other.token)).status,404);
  const inquiry=await inbound('عايز قميص قطني مميز ×2، التوصيل القاهرة','new171');assert.equal(inquiry.status,201);
  const suggestion=await assist(inquiry.conversationId),q=suggestion.quote;
  assert.equal(suggestion.suggestion.mock,true);assert.equal(q.productId,g.id);assert.equal(q.unitPrice,275.5);assert.equal(q.qty,2);assert.equal(q.shipping,60);assert.equal(q.total,611);
  const before=await own('GET','/catalog-import/export');assert.equal(before.status,200);assert.equal(before.excludedServices,1);
  assert.deepEqual(parseCatalogCsv(before.csv).rows,[{title:patch.title,price:275.5,stock:4,lowStockThreshold:2}]);
  assert.equal((await own('GET','/orders')).orders.length,0);
  const checkout={type:'order',eventId:'checkout171',conversationId:inquiry.conversationId,sender:'201012345678',quoteId:q.id,productId:g.id,qty:2,customerName:'عميل تجريبي',phone:'01012345678',governorate:'القاهرة',addressDetails:'شارع تجريبي 10، الدور الثاني',paymentMethod:'cod'};
  const draft=await call('POST',ip,checkout,undefined,key);assert.equal(draft.status,201);assert.equal(draft.order.total,611);
  assert.equal((await products()).find(x=>x.id===g.id).stock,4);
  const consent={type:'order_confirm',eventId:'consent171',conversationId:inquiry.conversationId,sender:'201012345678',orderId:draft.order.id,termsFingerprint:draft.order.termsFingerprint};
  assert.equal((await call('POST',ip,{...consent,eventId:'wrong171',sender:'201099999999'},undefined,key)).status,404);
  assert.equal((await call('POST',ip,{...consent,eventId:'stale171',termsFingerprint:'0'.repeat(64)},undefined,key)).status,409);
  // A catalog-only rename must not relabel an already presented pending order.
  // Privileged setup reproduces replacement, while rejection is tested at
  // the real public channel consent boundary. No public replacement is implied.
  await pools.adminPool.query('update orders set product_id=$1 where id=$2',[service.product.id,draft.order.id]);
  await pools.adminPool.query('update orders set product_id=$1 where id=$2',[g.id,draft.order.id]);
  assert.equal((await call('POST',ip,{...consent,eventId:'pre-replacement-token171'},undefined,key)).status,409);
  const replacement=await own('GET','/orders/'+draft.order.id+'/details');
  assert.notEqual(replacement.order.termsFingerprint,draft.order.termsFingerprint);
  consent.termsFingerprint=replacement.order.termsFingerprint;
  draft.order.termsFingerprint=replacement.order.termsFingerprint;
  const pendingFingerprint=draft.order.termsFingerprint;
  assert.equal((await own('PATCH','/products/'+g.id,{title:'قميص بعد العرض',expected:{title:patch.title,price:275.5,stock:4}})).status,200);
  const pending=await own('GET','/orders/'+draft.order.id+'/details');
  assert.equal(pending.order.productTitle,patch.title);assert.equal(pending.order.termsFingerprint,pendingFingerprint);
  assert.equal((await call('POST',ip,consent,undefined,key)).status,201);
  assert.equal((await own('POST','/orders/'+draft.order.id+'/confirm',{expectedTotal:611,termsFingerprint:draft.order.termsFingerprint})).status,200);
  assert.equal((await call('POST',ip,checkout,undefined,key)).duplicate,true);
  await own('POST','/orders/'+draft.order.id+'/confirm',{expectedTotal:611,termsFingerprint:draft.order.termsFingerprint});
  g=(await products()).find(x=>x.id===g.id);assert.equal(g.stock,2);
  let alerts=await own('GET','/stock/alerts');assert.equal(alerts.unread,1);assert.equal(alerts.alerts[0].productId,g.id);assert.equal(alerts.alerts[0].stockAtOpen,2);assert.equal(alerts.alerts[0].title,'قميص بعد العرض');
  assert.equal((await call('GET',ot+'/stock/alerts',undefined,other.token)).alerts.length,0);
  assert.equal((await call('POST',ot+'/stock/alerts/'+alerts.alerts[0].id+'/read',{},other.token)).status,404);
  assert.equal((await own('PATCH','/products/'+g.id,{...patch,stock:99})).status,409,'pre-sale editor cannot overwrite consumed stock');
  assert.equal((await products()).find(x=>x.id===g.id).stock,2);
  const after=await own('GET','/catalog-import/export');assert.equal(parseCatalogCsv(after.csv).rows[0].stock,2);
  const copy=await call('POST',ot+'/catalog-import/preview',{csv:after.csv},other.token);assert.equal(copy.status,200);
  assert.equal((await call('POST',ot+'/catalog-import/commit',{importId:copy.importId},other.token)).created,1);
  const copied=(await call('GET',ot+'/products',undefined,other.token)).products[0];assert.notEqual(copied.id,g.id);assert.equal(copied.stock,2);assert.equal(copied.title,'قميص بعد العرض');
  await own('POST','/stock/alerts/'+alerts.alerts[0].id+'/read',{});assert.equal((await own('GET','/stock/alerts')).unread,0);
  const restock=await own('PATCH','/products/'+g.id,{title:'قميص قطني جديد',price:300,stock:7,expected:{title:g.title,price:g.price,stock:g.stock}});assert.equal(restock.status,200);assert.equal((await own('GET','/stock/alerts')).alerts.length,0);
  const snapshots=(await pools.adminPool.query('select (select title_snapshot from sales_quotes where id=$1) old_title,(select unit_price::float8 from sales_quotes where id=$1) old_price,(select product_title_snapshot from orders where id=$2) order_title,(select unit_price::float8 from orders where id=$2) order_price,(select payment_status from orders where id=$2) payment_status',[old.id,draft.order.id])).rows[0];
  assert.deepEqual(snapshots,{old_title:'قميص أولي',old_price:250,order_title:patch.title,order_price:275.5,payment_status:'unpaid'});
  const listed=(await own('GET','/orders')).orders;assert.equal(listed.length,1);assert.equal(listed[0].productTitle,patch.title);
  const details=await own('GET','/orders/'+draft.order.id+'/details');assert.equal(details.order.productTitle,patch.title);
  const history=await own('GET','/customers/01012345678/orders');assert.equal(history.orders[0].productTitle,patch.title);
  console.log('LOCAL171 '+JSON.stringify({mode:'synthetic HTTP only',imported:1,reviewedCatalogEdit:true,quoteTotal:611,orders:1,soldStock:2,alertOpened:true,restocked:7,oldSnapshotsPreserved:true,serviceExportExcluded:1,noLiveEffects:true}));
 }finally{app.closeAllConnections?.();await new Promise(r=>app.close(r));await pools.stop();}
});
