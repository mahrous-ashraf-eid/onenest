// Round 60 UI contract: order details panel fails closed on any malformed or
// mismatched response — a merchant never sees partial numbers as verified truth.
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

function setup(fetcher,lang='ar'){
 const els=new Map();
 const el=id=>{if(!els.has(id))els.set(id,{innerHTML:'stale',textContent:'stale',dataset:{},isConnected:true});return els.get(id);};
 const ctx={fetch:fetcher,token:'t',tenantId:'t1',authGen:1,lastOrders:[{id:ORDER_ID}],Date,JSON,Number,Array,Object,console,
   document:{getElementById:el,documentElement:{lang,dataset:{}}},$:el};
 const helpers=src.slice(src.indexOf('const $ ='),src.indexOf('const api ='));
 const api=src.slice(src.indexOf('const api ='),src.indexOf('const msg ='));
 const consts=src.slice(src.indexOf('const PAYM'),src.indexOf('function orderCard'));
 const block=src.slice(src.indexOf('// تفاصيل الأوردر الكاملة (060)'),src.indexOf('async function loadOrders'));
 const i18n=src.slice(src.indexOf('const HD_I18N'),src.indexOf('function hdApplyLang'));
 const trFn=src.slice(src.indexOf('const tr = '),src.indexOf('function renderDynamic'));
 runInNewContext(helpers+'\n'+api+'\n'+consts+'\n'+i18n+'\n'+trFn+'\n'+block+'\nlastOrders=[{id:'+JSON.stringify(ORDER_ID)+'}];\nglobalThis.ops={toggleOrderDetails,orderDetailsValid,renderOrderDetails};',ctx);
 return {ops:ctx.ops,el};
}

test('valid stored details render exact breakdown, consent and provenance',async()=>{
 const {ops,el}=setup(async()=>({status:200,json:async()=>({order:validOrder,localOnly:true})}));
 await ops.toggleOrderDetails(0);
 const html=el('odx0').innerHTML;
 assert.equal(el('odx0').dataset.open,'1');
 assert.match(html,/تفاصيل الأوردر/);assert.match(html,/250 × 2/);assert.match(html,/560/);
 assert.match(html,/موافقة العميل/);assert.match(html,/201012345678/);assert.match(html,/مسودة عرض سعر/);
 assert.match(html,/بيانات محلية مسجلة فقط/);
 // toggling again collapses and clears
 await ops.toggleOrderDetails(0);
 assert.equal(el('odx0').dataset.open,'0');assert.equal(el('odx0').innerHTML,'');
});

test('malformed, mismatched, error and offline responses fail closed with no stale numbers',async()=>{
 const cases=[
  async()=>({status:200,json:async()=>({})}),
  async()=>({status:200,json:async()=>({order:{}})}),
  async()=>({status:200,json:async()=>({order:{...validOrder,total:'560'}})}),
  async()=>({status:200,json:async()=>({order:{...validOrder,qty:'2'}})}),
  async()=>({status:200,json:async()=>({order:{...validOrder,id:'ord_other000000000000'}})}),
  async()=>({status:200,json:async()=>({order:{...validOrder,customerConfirmedAt:42}})}),
  async()=>({status:200,json:async()=>({order:null})}),
  async()=>({status:500,json:async()=>({order:validOrder})}),
  async()=>{throw Error('offline');},
 ];
 for(const fetcher of cases){
  const {ops,el}=setup(fetcher);
  await ops.toggleOrderDetails(0);
  const html=el('odx0').innerHTML;
  assert.equal(el('odx0').dataset.open,'0');
  assert.match(html,/تعذر التحقق من تفاصيل الأوردر/);
  assert.doesNotMatch(html,/560/);
 }
});

test('validator rejects every missing or wrongly typed rendered field',async()=>{
 const {ops}=setup(async()=>({status:200,json:async()=>({order:validOrder})}));
 assert.equal(ops.orderDetailsValid(validOrder,ORDER_ID),true);
 for(const key of Object.keys(validOrder)){
  const bad={...validOrder,[key]:undefined};
  assert.equal(ops.orderDetailsValid(bad,ORDER_ID),false,'missing '+key);
 }
 assert.equal(ops.orderDetailsValid({...validOrder,termsFingerprint:null},ORDER_ID),true,'nullable fingerprint');
 assert.equal(ops.orderDetailsValid({...validOrder,customerName:null},ORDER_ID),false,'name required');
});

test('order details render fully localized in English',async()=>{
 const {ops,el}=setup(async()=>({status:200,json:async()=>({order:validOrder,localOnly:true})}),'en');
 await ops.toggleOrderDetails(0);
 const html=el('odx0').innerHTML;
 assert.match(html,/Order details/);assert.match(html,/EGP 560/);assert.match(html,/Shipping/);
 assert.match(html,/Customer terms consent recorded/);assert.match(html,/tagged quote draft/);
 assert.match(html,/Locally recorded data only/);assert.match(html,/Cash on delivery/);
 assert.ok(!/[\u0600-\u06FF]/.test(html.replace(/[\u0600-\u06FF]*منى|القاهرة|قميص|شارع 10/g,'')),'no untranslated chrome strings');
});

test('legacy missing order title is explicit in both locales, never a current catalog name',()=>{
 for(const lang of ['ar','en']){
  const {ops}=setup(async()=>{},lang),d={...validOrder,productTitle:null};
  assert.equal(ops.orderDetailsValid(d,ORDER_ID),true);
  const html=ops.renderOrderDetails(d);
  assert.match(html,lang==='ar'?/اسم المنتج وقت الطلب غير مسجل/:/Product name at order time was not recorded/);
  assert.ok(!html.includes('undefined'));
 }
});

test('detached detail target never receives a late response',async()=>{
 let release;const pending=new Promise(r=>release=r);const{ops,el}=setup(async()=>{await pending;return{status:200,json:async()=>({order:validOrder})};});
 const work=ops.toggleOrderDetails(0);el('odx0').isConnected=false;el('odx0').innerHTML='CURRENT_SENTINEL';release();await work;assert.equal(el('odx0').innerHTML,'CURRENT_SENTINEL');
});
