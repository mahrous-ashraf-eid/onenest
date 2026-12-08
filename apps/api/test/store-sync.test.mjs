import {test} from 'node:test';
import assert from 'node:assert/strict';
const {normalizeProduct,normalizeOrder,idempotencyKey,diffCatalog}=await import('../src/providers/store-sync.mjs');

const prod={id:'wp_1',title:'هودي شتوي',priceMinor:50000,currency:'EGP',stock:12,updatedAt:'2026-11-23T00:00:00Z'};

test('normalizeProduct validates identity, integer money, stock and timestamp',()=>{
 const ok=normalizeProduct(prod);assert.equal(ok.state,'ok');assert.equal(ok.product.priceMinor,50000);assert.equal(ok.product.currency,'EGP');
 assert.equal(normalizeProduct({...prod,priceMinor:500.5}).reason,'bad-money');
 assert.equal(normalizeProduct({...prod,currency:'XXX'}).reason,'bad-money');
 assert.equal(normalizeProduct({...prod,currency:undefined}).reason,'bad-money');
 assert.equal(normalizeProduct({...prod,stock:-1}).reason,'bad-stock');
 assert.equal(normalizeProduct({...prod,stock:1.5}).reason,'bad-stock');
 assert.equal(normalizeProduct({...prod,id:'has space'}).reason,'bad-identity');
 assert.equal(normalizeProduct({...prod,title:'  '}).reason,'bad-identity');
 assert.equal(normalizeProduct({...prod,updatedAt:'not-a-date'}).reason,'bad-timestamp');
});

test('normalizeOrder keeps redacted shopper fields incomplete and never guesses',()=>{
 const order={id:'wo_1',lines:[{productId:'wp_1',qty:2,unitPriceMinor:50000}],totalMinor:100060,currency:'EGP',
  customer:{name:'منى',phone:null,address:null}};
 const ok=normalizeOrder(order);assert.equal(ok.state,'ok');
 assert.equal(ok.order.customer.phone.value,null);assert.equal(ok.order.customer.phone.verified,false);
 assert.equal(ok.order.customerComplete,false);
 assert.equal(ok.order.totalsMatch,true);assert.equal(ok.order.linesSumMinor,100000);
 assert.equal(normalizeOrder({...order,lines:[{productId:'wp_1',qty:0,unitPriceMinor:1}]}).reason,'bad-line');
 assert.equal(normalizeOrder({...order,totalMinor:99.9}).reason,'bad-money');
 assert.equal(normalizeOrder({...order,lines:[]}).reason,'bad-identity');
});

test('idempotencyKey is stable and rejects ambiguous parts',()=>{
 const a=idempotencyKey({platform:'wuilt',storeId:'st1',eventType:'order.created',eventId:'ev9'});
 const b=idempotencyKey({platform:'wuilt',storeId:'st1',eventType:'order.created',eventId:'ev9'});
 assert.equal(a.state,'ok');assert.equal(a.key,b.key);
 assert.equal(idempotencyKey({platform:'wuilt',storeId:'st1',eventType:'x',eventId:'bad id'}).state,'invalid');
 assert.equal(idempotencyKey({platform:'wiult:x',storeId:'st1',eventType:'x',eventId:'ev'}).state,'invalid');
});

test('diffCatalog holds price/stock conflicts, updates titles, flags missing',()=>{
 const local=[{storeProductId:'wp_1',title:'هودي شتوي',priceMinor:50000,currency:'EGP',stock:12},
              {storeProductId:'wp_2',title:'تيشيرت',priceMinor:20000,currency:'EGP',stock:5}];
 const remote=[{...prod,priceMinor:55000,stock:10},prod&&{id:'wp_3',title:'جديد',priceMinor:1000,currency:'EGP',stock:1,updatedAt:'2026-11-23T00:00:00Z'}];
 const d=diffCatalog(local,remote,{remoteSnapshotAt:'2026-11-23T01:00:00Z'});assert.equal(d.state,'ok');
 assert.equal(d.conflicts.length,1);assert.equal(d.conflicts[0].resolution,'hold');
 assert.deepEqual(d.conflicts[0].changed,['price','stock']);
 assert.equal(d.upserts.length,1);assert.equal(d.upserts[0].kind,'new');
 assert.equal(d.missing.length,1);assert.equal(d.missing[0].storeProductId,'wp_2');assert.equal(d.missing[0].resolution,'hold');
 const titled=diffCatalog(local,[{...prod,title:'هودي شتوي — تخفيض'},{id:'wp_2',title:'تيشيرت',priceMinor:20000,currency:'EGP',stock:5,updatedAt:'2026-11-23T00:00:00Z'}],{remoteSnapshotAt:'2026-11-23T01:00:00Z'});
 assert.equal(titled.conflicts.length,0);assert.equal(titled.upserts.length,1);assert.deepEqual(titled.upserts[0].changed,['title']);
 assert.equal(diffCatalog(local,[{...prod,currency:'USD'}],{remoteSnapshotAt:'2026-11-23T01:00:00Z'}).conflicts[0].changed.includes('price'),true);
 assert.equal(diffCatalog(local,remote).reason,'bad-snapshot-time');
 assert.equal(diffCatalog(local,[{...prod,updatedAt:'2026-11-25T00:00:00Z'}],{remoteSnapshotAt:'2026-11-23T01:00:00Z'}).reason,'bad-remote:future-item');
 const synced=diffCatalog([{storeProductId:'wp_1',title:'هودي شتوي',priceMinor:50000,currency:'EGP',stock:12,lastSyncedAt:'2026-11-22T00:00:00Z'}],
  [{...prod,title:'اسم قديم',updatedAt:'2026-11-21T00:00:00Z'}],{remoteSnapshotAt:'2026-11-23T01:00:00Z'});
 assert.equal(synced.stale.length,1);assert.equal(synced.stale[0].resolution,'hold');assert.equal(synced.upserts.length,0);
});

test('diffCatalog rejects duplicate local and remote IDs instead of silently choosing a record',()=>{
 const opts={remoteSnapshotAt:'2026-11-23T01:00:00Z'};
 const local={storeProductId:prod.id,title:prod.title,priceMinor:prod.priceMinor,currency:prod.currency,stock:prod.stock};
 assert.deepEqual(diffCatalog([local,{...local,stock:0}],[prod],opts),{state:'invalid',reason:'duplicate-local-id'});
 assert.deepEqual(diffCatalog([],[prod,{...prod,stock:0}],opts),{state:'invalid',reason:'duplicate-remote-id'});
 assert.deepEqual(diffCatalog([],[prod,prod],opts),{state:'invalid',reason:'duplicate-remote-id'});
 assert.deepEqual(diffCatalog([local,local],[prod],opts),{state:'invalid',reason:'duplicate-local-id'});
});

test('diffCatalog validates local comparison values and keeps inputs immutable',()=>{
 const opts={remoteSnapshotAt:'2026-11-23T01:00:00Z'};
 const local={storeProductId:prod.id,title:prod.title,priceMinor:prod.priceMinor,currency:prod.currency,stock:prod.stock};
 for(const bad of [{priceMinor:0.1},{currency:'XXX'},{stock:-1},{title:''},{priceMinor:undefined}]){
  assert.equal(diffCatalog([{...local,...bad}],[prod],opts).reason,'bad-local');
 }
 const frozenLocal=Object.freeze({...local}),frozenRemote=Object.freeze({...prod,stock:9});
 const d=diffCatalog(Object.freeze([frozenLocal]),Object.freeze([frozenRemote]),Object.freeze(opts));
 assert.equal(d.state,'ok');assert.equal(d.conflicts.length,1);assert.equal(d.conflicts[0].resolution,'hold');
 assert.equal(frozenLocal.stock,12);assert.equal(frozenRemote.stock,9);
});
