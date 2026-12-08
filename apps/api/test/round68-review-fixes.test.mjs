// Round 68 review fixes (rejection of c756613):
// 1. Stored XSS: paymentReference / governorate / audit orderId interpolated raw into innerHTML.
// 2. makeSummary rendered raw i18n keys ('payCod') instead of the translated label.
// 3. Language toggle re-render clobbered the in-progress order's selected product
//    and collapsed expanded order details.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const src=await readFile(new URL('../../web/public/app.js',import.meta.url),'utf8');

const ORDER_ID='ord_abc123def456abc789';
const validOrder={
 id:ORDER_ID,status:'customer_confirmed',qty:2,unitPrice:250,shipping:60,total:560,
 createdAt:'2026-11-22T20:00:00.000Z',summaryAt:'2026-11-22T20:01:00.000Z',customerConfirmedAt:'2026-11-22T20:05:00.000Z',
 customerName:'منى',phone:'01055544433',governorate:'القاهرة',addressDetails:'شارع 10',landmark:null,notes:null,
 paymentMethod:'cod',paymentStatus:'unpaid',paymentReference:null,paymentVerifiedAt:null,
 unpaidOverrideBy:null,unpaidOverrideAt:null,termsFingerprint:'abc123fingerprint',
 sourceChannelId:'ch_1',sourceConversationId:'cv_1',sourceQuoteId:'sq_1',shopperHandle:'201012345678',
 productTitle:'قميص',productId:'p_1'};

function setup(fetcher){
 const els=new Map();
 const el=id=>{
  if(!els.has(id)){
   const o={value:'',textContent:'',dataset:{},isConnected:true,style:{},className:'',classList:{add(){},toggle(){},remove(){},contains(){return false;}}};
   let html='';
   Object.defineProperty(o,'innerHTML',{get:()=>html,set:(v)=>{html=String(v);if(id==='oProduct')o.value='';}});
   els.set(id,o);
  }
  return els.get(id);
 };
 const ctx={fetch:fetcher,token:'t',tenantId:'t1',Date,JSON,Number,Array,Object,String,Math,console,
  document:{getElementById:el,addEventListener(){}},$:el,hdRoot:{lang:'ar',dataset:{}},
  msg:(id,text,ok)=>{el(id).textContent=text;el(id).ok=ok;},loadOrders:()=>{}};
 const A=src.slice(src.indexOf('const $ ='),src.indexOf('const api ='));
 const B=src.slice(src.indexOf('const api ='),src.indexOf('const msg ='));
 const C=src.slice(src.indexOf('const HD_I18N ='),src.indexOf('const hdRoot ='));
 const D=src.slice(src.indexOf('const tr = (key'),src.indexOf('function renderDynamic'));
 const E=src.slice(src.indexOf('const PAYM'),src.indexOf('function orderCard'));
 const F=src.slice(src.indexOf('function orderCard'),src.indexOf('let odOpen = null;'));
 const G=src.slice(src.indexOf('// تفاصيل الأوردر الكاملة (060)'),src.indexOf('async function loadOrders'));
 const H=src.slice(src.indexOf('function renderOrders'),src.indexOf('function orderRow'));
 const I=src.slice(src.indexOf('let lastSummary = null'),src.indexOf('// مراجعة 22'));
 const J=src.slice(src.indexOf('function renderProducts'),src.indexOf('async function genCaptionIdx'));
 runInNewContext('let lastProducts=[];let editingProduct=null;let lastAlertsData=null;\n'+A+'\n'+B+'\n'+C+'\n'+D+'\n'+E+'\n'+F+'\n'+G+'\n'+H+'\n'+I+'\n'+J+'\nglobalThis.ops={orderCard,renderOrderDetails,makeSummary,renderProducts,renderOrders,toggleOrderDetails,setProducts:(p)=>{lastProducts=p;},setOrders:(o)=>{lastOrders=o;}};',ctx);
 return {ops:ctx.ops,el,els};
}

test('orderCard escapes a hostile stored payment reference (stored XSS regression)',()=>{
 const {ops}=setup(async()=>({status:200,json:async()=>({})}));
 const html=ops.renderOrderDetails({...validOrder,paymentMethod:'vodafone_cash',paymentStatus:'awaiting_verification',paymentReference:'<img src=x onerror=alert(1)>'});
 assert.ok(!html.includes('<img src=x'),'raw markup must not reach innerHTML');
 assert.ok(html.includes('&lt;img src=x'),'reference must render escaped');
 assert.ok(html.includes('فودافون كاش'),'payment method renders its translated label');
});

test('makeSummary renders translated payment label, never a raw i18n key, and escapes governorate',async()=>{
 const fetcher=async()=>({status:201,json:async()=>({order:{id:'o1',unitPrice:100,shipping:10,total:210,termsFingerprint:'fp'},draftExisting:false})});
 for(const [method,label,key] of [['cod','عند الاستلام','payCod'],['vodafone_cash','فودافون كاش','payVfc'],['instapay','إنستاباي','payIp']]){
  const {ops,el}=setup(fetcher);
  el('oProduct').value='p1';el('oQty').value='2';el('oGov').value='القاهرة';
  el('oName').value='منى';el('oPhone').value='01055544433';el('oPayment').value=method;
  await ops.makeSummary();
  const html=el('oSummary').innerHTML;
  assert.ok(!html.includes(key),`summary must not show raw key ${key}`);
  assert.ok(html.includes(label),`summary must show translated label ${label}`);
 }
 const {ops,el}=setup(fetcher);
 el('oProduct').value='p1';el('oQty').value='1';el('oGov').value='<script>alert(1)</script>';
 el('oName').value='x';el('oPhone').value='01';el('oPayment').value='cod';
 await ops.makeSummary();
 const html=el('oSummary').innerHTML;
 assert.ok(!html.includes('<script>alert(1)</script>'),'governorate markup must not reach innerHTML');
 assert.ok(html.includes('&lt;script&gt;'),'governorate must render escaped');
});

test('language re-render preserves the selected product of an in-progress order',()=>{
 const {ops,el}=setup(async()=>({status:200,json:async()=>({})}));
 ops.setProducts([{id:'p1',title:'تيشيرت',price:100,stock:5,lowStock:false,lowStockThreshold:null},{id:'p2',title:'هودي',price:200,stock:9,lowStock:false,lowStockThreshold:null}]);
 ops.renderProducts();
 el('oProduct').value='p2'; // merchant picks a product mid-order
 ops.renderProducts();      // language toggle re-render (stub resets selection like real DOM)
 assert.equal(el('oProduct').value,'p2');
 // a removed product falls back instead of pointing at a ghost id
 el('oProduct').value='p2';
 ops.setProducts([{id:'p1',title:'تيشيرت',price:100,stock:5,lowStock:false,lowStockThreshold:null}]);
 ops.renderProducts();
 assert.notEqual(el('oProduct').value,'p2');
});

test('expanded details follow the stable order id, not the list index',async()=>{
 const other={...validOrder,id:'ord_other000000000000',customerName:'سارة'};
 const byUrl=async(url)=>({status:200,json:async()=>({order:String(url).includes(other.id)?other:validOrder,localOnly:true})});
 const {ops,el,els}=setup(byUrl);
 ops.setOrders([validOrder,other]);
 ops.renderOrders();
 await ops.toggleOrderDetails(0); // open منى's order
 assert.equal(el('odx0').dataset.open,'1');
 ops.setOrders([other,validOrder]); // list reorders: منى's order moves to index 1
 els.delete('odx0');els.delete('odx1');
 ops.renderOrders();
 await new Promise((r)=>setTimeout(r,0));
 assert.equal(el('odx1').dataset.open,'1','the same order re-opens at its new index');
 assert.match(el('odx1').innerHTML,/منى/);
 assert.notEqual(el('odx0').dataset.open,'1','a different order must not inherit the open panel');
});

test('language re-render keeps the expanded order details open',async()=>{
 const fetcher=async()=>({status:200,json:async()=>({order:validOrder,localOnly:true})});
 const {ops,el,els}=setup(fetcher);
 ops.setOrders([validOrder]);
 ops.renderOrders();
 await ops.toggleOrderDetails(0);
 assert.equal(el('odx0').dataset.open,'1');
 assert.match(el('odx0').innerHTML,/تفاصيل الأوردر/);
 els.delete('odx0'); // real re-render rebuilds the row DOM
 ops.renderOrders();
 await new Promise((r)=>setTimeout(r,0));
 assert.equal(el('odx0').dataset.open,'1','expanded details survive the re-render');
 assert.match(el('odx0').innerHTML,/تفاصيل الأوردر/);
});
