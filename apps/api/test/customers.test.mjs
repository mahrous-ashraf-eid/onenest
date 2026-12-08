import{fixtureDatabaseDir}from'./fixture-database.mjs';
// Round 82: customer record aggregated from recorded orders by stored phone.
// Display aggregation only - not identity proof. Local synthetic data only.
import {test} from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5914';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');

test('customers aggregate recorded orders by phone with isolation and boundaries',async()=>{
 const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools),server=createApp(repo,{rateLimitMax:10000});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(method,path,body,token)=>{const res=await fetch(base+path,{method,headers:{'content-type':'application/json',connection:'close',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json().catch(()=>null)};};
 try{
  const signup=await call('POST','/api/signup',{email:'cust@x.test',password:'synthetic-test-password',businessName:'متجر العملاء'});assert.equal(signup.status,201);
  const s=signup.data,t='/api/tenants/'+s.tenantId;
  const other=await call('POST','/api/signup',{email:'cust2@x.test',password:'synthetic-test-password',businessName:'متجر آخر'});assert.equal(other.status,201);
  const product=await call('POST',t+'/products',{title:'هودي',price:500,stock:20},s.token);assert.equal(product.status,201);
  const pid=product.data.product.id;
  const mk=(n,phone,d)=>call('POST',t+'/orders',{productId:pid,qty:1,customerName:n,phone,governorate:'القاهرة',addressDetails:'عنوان',paymentMethod:'cod',draftId:d},s.token);
  assert.equal((await mk('منى','01055544433','d-c1')).status,201);
  assert.equal((await mk('منى','01055544433','d-c2')).status,201);
  assert.equal((await mk('سارة','01099988877','d-c3')).status,201);

  const list=await call('GET',t+'/customers',undefined,s.token);
  assert.equal(list.status,200);assert.equal(list.data.aggregatedFromRecordedOrders,true);
  assert.equal(list.data.customers.length,2);
  const mona=list.data.customers.find(c=>c.phone==='01055544433');
  assert.equal(mona.customerName,'منى');assert.equal(mona.ordersCount,2);
  assert.equal(mona.totalRecorded,1120);assert.equal(mona.lastStatus,'summary');
  assert.equal(typeof mona.lastOrderAt,'string');

  const orders=await call('GET',t+'/customers/'+encodeURIComponent('01055544433')+'/orders',undefined,s.token);
  assert.equal(orders.status,200);assert.equal(orders.data.orders.length,2);
  assert.ok(orders.data.orders.every(o=>o.productTitle==='هودي'));

  // Boundaries: auth, tenant isolation, unknown phone yields empty, malformed phone 400, method
  assert.equal((await call('GET',t+'/customers')).status,401);
  assert.equal((await call('GET',t+'/customers',undefined,other.data.token)).status,404);
  const none=await call('GET',t+'/customers/'+encodeURIComponent('01000000000')+'/orders',undefined,s.token);
  assert.equal(none.status,200);assert.equal(none.data.orders.length,0);
  assert.equal((await call('GET',t+'/customers/'+encodeURIComponent('x'.repeat(60))+'/orders',undefined,s.token)).status,400);
  assert.equal((await call('POST',t+'/customers',{},s.token)).status,405);

  // Malformed percent-encoding in the URL must 400, not 500
  const bad=await fetch(base+t+'/customers/%E0%A4%A/orders',{headers:{authorization:'Bearer '+s.token},connection:'close'});assert.equal(bad.status,400);
  // Invalid cursor / snapshot params rejected
  assert.equal((await call('GET',t+'/customers?cursor=not-base64',undefined,s.token)).status,400);
  assert.equal((await call('GET',t+'/customers?cursor='+Buffer.from('{"t":"2026-01-01T00:00:00Z","p":"x"}').toString('base64url'),undefined,s.token)).status,400);
  assert.equal((await call('GET',t+'/customers?asOf=not-a-date',undefined,s.token)).status,400);
  assert.equal((await call('GET',t+'/customers?asOf='+encodeURIComponent(new Date(Date.now()+3600e3).toISOString()),undefined,s.token)).status,400);

  // Recorded vs paid: verify one payment; recorded keeps including drafts/canceled
  const all=await call('GET',t+'/customers',undefined,s.token);
  const monaRow=all.data.customers.find(c=>c.phone==='01055544433');
  assert.equal(monaRow.totalPaidVerified,0);assert.equal(monaRow.canceledCount,0);
  // Positive verified-payment coverage: verify one of منى's orders, totalPaidVerified rises, recorded unchanged
  const monaOrders=await call('GET',t+'/customers/'+encodeURIComponent('01055544433')+'/orders',undefined,s.token);
  const vid=monaOrders.data.orders[0].id,vtotal=monaOrders.data.orders[0].total;
  const vf=await call('POST',t+'/orders/'+vid+'/payment',{action:'verify',reference:'INSTA-TEST-1'},s.token);
  assert.equal(vf.status,200,JSON.stringify(vf.data));
  const all2=await call('GET',t+'/customers',undefined,s.token);
  const monaRow2=all2.data.customers.find(c=>c.phone==='01055544433');
  assert.equal(monaRow2.totalPaidVerified,vtotal);
  assert.equal(monaRow2.totalRecorded,monaRow.totalRecorded,'recorded total still includes every recorded order');

  // Staff without the orders section is denied
  const staff=await call('POST','/api/signup',{email:'staff@x.test',password:'synthetic-test-password',businessName:'متجر الموظف'});assert.equal(staff.status,201);
  await pools.adminPool.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'member',array['inbox'])",[s.tenantId,staff.data.userId]);
  assert.equal((await call('GET',t+'/customers',undefined,staff.data.token)).status,403);
  assert.equal((await call('GET',t+'/customers/'+encodeURIComponent('01055544433')+'/orders',undefined,staff.data.token)).status,403);

  // Explicit truncation + snapshot-stable cursor pagination: seed 105 more customers
  for(let i=0;i<105;i++){
    const ph='011'+String(10000000+i);
    const r=await mk('عميل '+i,ph,'d-bulk-'+i,'القاهرة');assert.equal(r.status,201);
  }
  const p1=await call('GET',t+'/customers',undefined,s.token);
  assert.equal(p1.status,200);assert.equal(p1.data.customers.length,100);
  assert.equal(p1.data.truncated,true);assert.equal(p1.data.totalCustomers,107);assert.ok(p1.data.nextCursor);assert.ok(p1.data.asOf);
  const q=(u)=>t+'/customers?cursor='+encodeURIComponent(p1.data.nextCursor)+'&asOf='+encodeURIComponent(p1.data.asOf);
  // Deterministic per snapshot: repeated calls return identical ordering
  const again=await call('GET',t+'/customers',undefined,s.token);
  assert.deepEqual(again.data.customers.map(c=>c.phone),p1.data.customers.map(c=>c.phone));
  // Drift case 1: an UNSEEN customer (in the remaining 7) gets a new order that moves them ahead of the cursor.
  // With asOf snapshot they must still appear on page 2 (keyset alone would skip them).
  const rest=await call('GET',q(),undefined,s.token);
  assert.equal(rest.data.customers.length,7);
  const movedPhone=rest.data.customers[rest.data.customers.length-1].phone;
  const r1=await mk('عميل عاد',movedPhone,'d-drift-1','القاهرة');assert.equal(r1.status,201);
  // Drift case 2: a brand-new customer arrives mid-pagination.
  const r2=await mk('وافد جديد','01299900099','d-drift-2','القاهرة');assert.equal(r2.status,201);
  const p2=await call('GET',q(),undefined,s.token);
  assert.equal(p2.status,200);
  assert.deepEqual(p2.data.customers.map(c=>c.phone),rest.data.customers.map(c=>c.phone),'snapshot page 2 unchanged by concurrent inserts');
  assert.equal(p2.data.truncated,false);assert.equal(p2.data.nextCursor,null);
  const phones1=new Set(p1.data.customers.map(c=>c.phone));
  for(const c of p2.data.customers) assert.ok(!phones1.has(c.phone),'no overlap between pages');
  assert.ok(!p2.data.customers.some(c=>c.phone==='01299900099'),'new customer excluded from the snapshot');
  // A fresh (no-snapshot) call sees the new state
  const fresh=await call('GET',t+'/customers',undefined,s.token);
  assert.equal(fresh.data.totalCustomers,108);
  assert.ok(fresh.data.customers.slice(0,3).some(c=>c.phone==='01299900099'||c.phone===movedPhone),'fresh call sees newest activity first');

  // Per-customer order history: full cursor navigation, no fixed 50-order ceiling
  for(let i=0;i<60;i++){const r=await mk('كثير الطلبات','01377766655','d-many-'+i,'القاهرة');assert.equal(r.status,201);}
  const o1=await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders',undefined,s.token);
  assert.equal(o1.data.orders.length,50);assert.equal(o1.data.truncated,true);assert.ok(o1.data.nextCursor);
  const o2=await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders?cursor='+encodeURIComponent(o1.data.nextCursor),undefined,s.token);
  assert.equal(o2.data.orders.length,10);assert.equal(o2.data.truncated,false);assert.equal(o2.data.nextCursor,null);
  const ids1=new Set(o1.data.orders.map(o=>o.id));
  for(const o of o2.data.orders) assert.ok(!ids1.has(o.id),'order pages do not overlap');
  // New order for this customer mid-navigation does not duplicate or shift older pages
  const r3=await mk('كثير الطلبات','01377766655','d-many-new','القاهرة');assert.equal(r3.status,201);
  const o2b=await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders?cursor='+encodeURIComponent(o1.data.nextCursor),undefined,s.token);
  assert.deepEqual(o2b.data.orders.map(o=>o.id),o2.data.orders.map(o=>o.id),'keyset order pages stable under new inserts');
  assert.equal((await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders?cursor=bad',undefined,s.token)).status,400);

  // مراجعة 84 — تعادل exact عند حد الصفحة: كل الأوردرات على نفس الطابع الزمني بالمللي ثانية.
  // الترتيب يصبح بالهاتف تصاعديًا فقط؛ التنقل يجب أن يجمع كل العملاء بلا تخطٍّ ولا تكرار.
  await pools.adminPool.query("update orders set created_at = '2026-11-20T10:00:00.000Z'");
  const t1=await call('GET',t+'/customers',undefined,s.token);
  assert.equal(t1.status,200);assert.equal(t1.data.customers.length,100);assert.equal(t1.data.truncated,true);
  const seen=new Set(t1.data.customers.map(c=>c.phone));
  let curT=t1.data.nextCursor,guard=0;
  while(curT&&guard++<5){
    const pg=await call('GET',t+'/customers?cursor='+encodeURIComponent(curT)+'&asOf='+encodeURIComponent(t1.data.asOf),undefined,s.token);
    assert.equal(pg.status,200);
    for(const c of pg.data.customers){assert.ok(!seen.has(c.phone),'tied phone repeated across pages: '+c.phone);seen.add(c.phone);}
    curT=pg.data.nextCursor;
  }
  assert.equal(seen.size,t1.data.totalCustomers,'every tied customer reached across pages');

  // نفس التعادل داخل سجل عميل واحد: صفحات الأوردرات تكمل بلا فقد عند طابع واحد.
  await pools.adminPool.query("update orders set created_at = '2026-11-20T11:00:00.000Z' where phone='01377766655'");
  const h1=await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders',undefined,s.token);
  const seenO=new Set(h1.data.orders.map(o=>o.id));let curO=h1.data.nextCursor,guardO=0;
  while(curO&&guardO++<5){
    const pg=await call('GET',t+'/customers/'+encodeURIComponent('01377766655')+'/orders?cursor='+encodeURIComponent(curO),undefined,s.token);
    assert.equal(pg.status,200);
    for(const o of pg.data.orders){assert.ok(!seenO.has(o.id),'tied order repeated: '+o.id);seenO.add(o.id);}
    curO=pg.data.nextCursor;
  }
  const cnt=await pools.adminPool.query("select count(*)::int as n from orders where phone='01377766655'");
  assert.equal(seenO.size,cnt.rows[0].n,'every tied order reached across pages');
 }finally{server.closeAllConnections?.();server.close();await pools.stop();}
});
