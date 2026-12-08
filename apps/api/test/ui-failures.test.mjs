import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const src=await readFile(new URL('../../web/public/app.js',import.meta.url),'utf8');
const i18n=src.slice(src.indexOf('const HD_I18N ='),src.indexOf('const hdRoot ='));
const tr="const tr=(k,v)=>{let s=HD_I18N.ar[k]!=null?HD_I18N.ar[k]:k;if(v)for(const x of Object.keys(v))s=s.split('{'+x+'}').join(String(v[x]));return s;};";
function setup(fetcher){
 const els=new Map();const el=id=>{if(!els.has(id))els.set(id,{value:'stale',textContent:'stale',disabled:false,hidden:false,style:{},querySelector(){return null;},classList:{add(){},toggle(){}},replaceChildren(){this.textContent='';}});return els.get(id);};
 const ctx={document:{querySelector(){return null;}},fetch:async(url,...rest)=>String(url).endsWith('/ai-modules')?{status:200,json:async()=>({modules:[]})}:fetcher(url,...rest),token:'local-test',tenantId:'test',hdRoot:{lang:'ar'},Date,JSON,$:el,msg:(id,text,ok)=>{el(id).textContent=text;el(id).ok=ok;}};
 const api=src.slice(src.indexOf('let authGen'),src.indexOf('const msg ='));
 const assistant=src.slice(src.indexOf('let assistantPromptGeneration='),src.indexOf('// تهيئة التاجر (060)'));
 const onboarding=src.slice(src.indexOf('async function loadOnboarding()'),src.indexOf('async function confirmObStep('));
 runInNewContext(api+'\nlet lastOb=null;\n'+i18n+'\n'+tr+'\nconst dtLocale=function(){return "ar-EG";};\n'+assistant+'\n'+onboarding+'\nglobalThis.ops={api,loadAssistant,saveNabihPrompt,loadOnboarding};',ctx);
 return {ops:ctx.ops,el};
}
test('injected network and 500 failures never retain editable assistant or claim saved',async()=>{
 for(const fetcher of [async()=>{throw Error('offline');},async()=>({status:500,json:async()=>({error:'provider secret should not surface'})})]){
  const {ops,el}=setup(fetcher);await ops.loadAssistant();
  assert.equal(el('npMerchant').disabled,true);assert.equal(el('npSave').style.display,'none');assert.equal(el('npMerchant').value,'');
  assert.equal(el('npPlatform').textContent,'');assert.ok(el('npMsg').textContent.length>0);
  await ops.saveNabihPrompt();assert.equal(el('npMsg').ok,false);assert.doesNotMatch(el('npMsg').textContent,/secret/);
 }
});
test('injected network and 500 onboarding reads clear stale progress and actions',async()=>{
 for(const fetcher of [async()=>{throw Error('offline');},async()=>({status:500,json:async()=>({})})]){
  const {ops,el}=setup(fetcher);await ops.loadOnboarding();
  assert.equal(el('obSteps').textContent,'');assert.equal(el('obDismiss').hidden,true);
  assert.equal(el('obFill').style.width,'0%');assert.equal(el('obFill2').style.width,'0%');
  assert.equal(el('obProgress2').textContent,'التقدم غير متحقق');assert.equal(el('obMsg').ok,false);
 }
});
test('malformed success response is not treated as success',async()=>{
 const {ops}=setup(async()=>({status:200,json:async()=>{throw Error('bad json');}}));
 assert.equal((await ops.api('/local')).status,502);
});

test('200 empty objects and wrong-shape successes fail closed for endpoint contracts',async()=>{
 for(const payload of [{},[],{merchantInstruction:42},{steps:[]},{steps:Array(7).fill({key:'x',kind:'derived',done:true}),doneCount:7,total:7}]){
  const {ops,el}=setup(async()=>({status:200,json:async()=>payload}));
  await ops.loadAssistant();assert.equal(el('npMerchant').disabled,true);assert.equal(el('npSave').style.display,'none');
  await ops.saveNabihPrompt();assert.equal(el('npMsg').ok,false);
  await ops.loadOnboarding();assert.equal(el('obDismiss').hidden,true);assert.equal(el('obSteps').textContent,'');
 }
});

const promptRead={merchantInstruction:'test',isDefault:false,updatedAt:'2026-11-22T20:00:00Z',platformPrompt:'platform',platformIsDefault:true,safetyBoundary:'boundary'};
const onboarding={steps:['store_profile','first_product','stock_alert','nabih_prompt','payment_instructions','channel_link','quotes_boundary'].map(key=>({key,kind:['store_profile','quotes_boundary'].includes(key)?'confirm':'derived',done:false})),doneCount:0,total:7,complete:false,dismissed:false,canManage:true};
test('endpoint contracts reject missing fields, wrong types, duplicate steps and invalid date',async()=>{
 const cases=[['/prompts',promptRead,['merchantInstruction','isDefault','updatedAt','platformPrompt','platformIsDefault','safetyBoundary']],['/onboarding',onboarding,['steps','doneCount','total','complete','dismissed','canManage']]];
 for(const [path,payload,fields] of cases){
  for(const key of fields){
   for(const bad of [undefined,null,42,[],{},'wrong']){
    if(typeof payload[key]==='string' && bad==='wrong')continue;
    const input={...payload,[key]:bad};const {ops}=setup(async()=>({status:200,json:async()=>input}));
    assert.equal((await ops.api('/api/tenants/test'+path)).status,502,`${path} ${key} ${String(bad)}`);
   }
  }
 }
 for(const input of [{...promptRead,updatedAt:'bad'}, {...onboarding,steps:Array(7).fill(onboarding.steps[0])},{...onboarding,doneCount:7,complete:true}]){
  const {ops}=setup(async()=>({status:200,json:async()=>input}));assert.equal((await ops.api('/api/tenants/test'+('merchantInstruction'in input?'/prompts':'/onboarding'))).status,502);
 }
});
test('valid read and mutation responses remain usable',async()=>{
 for(const [path,payload,opts] of [['/prompts',promptRead,{}],['/prompts',{merchantInstruction:'test',isDefault:false},{method:'PUT'}],['/onboarding',onboarding,{}],['/onboarding',onboarding,{method:'PUT'}],['/onboarding/dismiss',{dismissed:true},{method:'POST'}]]){
  const {ops}=setup(async()=>({status:200,json:async()=>payload}));assert.equal((await ops.api('/api/tenants/test'+path,opts)).status,200,path);
 }
 const {ops,el}=setup(async()=>({status:200,json:async()=>promptRead}));await ops.loadAssistant();assert.equal(el('npMerchant').disabled,false);assert.equal(el('npMerchant').value,'test');
});

test('local sales status clears stale content for wrong shape and errors',async()=>{
 const fn=src.slice(src.indexOf('async function loadLocalSalesStatus('),src.indexOf('async function salesAssist()'));
 for(const response of [{status:200,data:{}},{status:500,data:{}},{status:200,data:{localFixture:true,sendAuthorized:false,operations:[{}]}}]){
  const el={textContent:'stale prepared response',innerHTML:'stale'};
  const ctx={$:()=>el,api:async()=>response,openConv:'c',tenantId:'t'};
  const fences=src.slice(src.indexOf('function conversationContext('),src.indexOf('async function openConversation('));
  runInNewContext("let convGen=0,authGen=0;\n"+i18n+'\n'+tr+'\n'+fences+'\n'+fn+';globalThis.run=loadLocalSalesStatus;',ctx);await ctx.run('c');
  assert.match(el.textContent,/تعذر التحقق/);assert.doesNotMatch(el.textContent,/stale/);
 }
});
