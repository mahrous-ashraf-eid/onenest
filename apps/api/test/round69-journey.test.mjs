// Round 69 regression: manual E2E journey checks (uicheck-r69e2e) as repeatable assertions.
// 1) Real auth populates the drawer user card (store name, email, avatar initial).
// 2) Unread stock alerts drive the header bell badge and the alerts badge.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const src=await readFile(new URL('../../web/public/app.js',import.meta.url),'utf8');

function mkCtx(){
 const els=new Map();
 const el=id=>{if(!els.has(id))els.set(id,{innerHTML:'',textContent:'',dataset:{},classList:(()=>{const m=new Set();return{add:c=>m.add(c),remove:c=>m.delete(c),toggle(c,force){const on=force??!m.has(c);if(on)m.add(c);else m.delete(c);return on;},contains:c=>m.has(c)};})()});return els.get(id);};
 const ctx={Date,JSON,Number,Array,Object,String,console,
  sessionStorage:{_m:new Map(),getItem(k){return this._m.get(k)??null;},setItem(k,v){this._m.set(k,v);}},
  requestAnimationFrame(){},location:{reload(){}},
  document:{getElementById:el,addEventListener(){},documentElement:{lang:'ar',dataset:{}}},$:el};
 const helpers=src.slice(src.indexOf('const $ ='),src.indexOf('const api ='));
 const i18n=src.slice(src.indexOf('const HD_I18N'),src.indexOf('function hdApplyLang'));
 const trFn=src.slice(src.indexOf('const tr = '),src.indexOf('function renderDynamic'));
 return {ctx,el,prelude:helpers+'\n'+i18n+'\n'+trFn+'\n'};
}

test('enterDash populates user identity card from real auth session',async()=>{
 const {ctx,el,prelude}=mkCtx();
 const block=src.slice(src.indexOf('async function enterDash'),src.indexOf('const STATUS_AR'));
 ctx.api=async()=>({status:200,data:{tenants:[{id:'t1',businessName:'متجر التجربة'}]}});
 ctx.tenantId='t1';
 for(const f of ['refreshBalance','loadMyTopups','loadProducts','loadStockAlerts','loadOrders','loadConversations','loadPlans','loadChannels','loadGovernorates','loadOnboarding'])ctx[f]=()=>{};
 ctx.hdNavFade=()=>{};
 ctx.sessionStorage.setItem('wk_email','merchant@x.test');
 runInNewContext(prelude+'const SECTIONS=[];\n'+block+'\nglobalThis.ops={enterDash};',ctx);
 await ctx.ops.enterDash();
 assert.equal(el('userEmail').textContent,'merchant@x.test');
 assert.equal(el('duName').textContent,'متجر التجربة');
 assert.equal(el('duSub').textContent,'merchant@x.test');
 assert.equal(el('duAvatar').textContent,'m');
});

test('unread stock alerts drive bell badge; zero hides it',()=>{
 const {ctx,el,prelude}=mkCtx();
 const block=src.slice(src.indexOf('function renderAlerts'),src.indexOf('function renderNeedYou'));
 runInNewContext(prelude+'function renderNeedYou(){}\n'+block+'\nglobalThis.ops={renderAlerts};',ctx);
 ctx.lastAlertsData={unread:2,alerts:[{id:'a1',title:'هودي',stock:3,threshold:5,readAt:null}]};
 ctx.ops.renderAlerts();
 assert.equal(el('hdrBellBadge').textContent,'2');
 assert.match(el('alertBadge').textContent,/2/);
 ctx.lastAlertsData={unread:0,alerts:[]};
 ctx.ops.renderAlerts();
 assert.match(el('alertList').innerHTML,/لا|مفيش|no/i);
 assert.ok(el('hdrBellBadge').classList.contains('hidden'),'bell badge hidden at zero unread');
 assert.ok(el('alertBadge').classList.contains('hidden'),'alerts badge hidden at zero unread');
 ctx.lastAlertsData={unread:2,alerts:[{id:'a1',title:'هودي',stock:3,threshold:5,readAt:null}]};
 ctx.ops.renderAlerts();
 assert.ok(!el('hdrBellBadge').classList.contains('hidden'),'bell badge visible with unread');
});
