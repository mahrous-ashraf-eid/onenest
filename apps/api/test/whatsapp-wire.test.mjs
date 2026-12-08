import {test} from 'node:test';
import assert from 'node:assert/strict';
import {serviceWindow,encodeServiceText,decodeAcceptance,reduceReceipt} from '../src/providers/whatsapp-wire.mjs';
const expected={providerMessageId:'wamid.contract',recipient:'+201012345678'};
const receipt=(status,extra={})=>({id:expected.providerMessageId,recipient_id:'201012345678',status,timestamp:'1795380000',...extra});
test('WhatsApp window boundary is eligibility only, fail closed on unverified/future times',()=>{
 assert.equal(serviceWindow({now:86400000,lastInboundAt:1}).eligible,true);
 assert.equal(serviceWindow({now:86400000,lastInboundAt:0}).reason,'template-required');
 for(const lastInboundAt of [null,'1',-1,86400001,NaN])assert.equal(serviceWindow({now:86400000,lastInboundAt}).eligible,false);
 assert.equal('free' in serviceWindow({now:10,lastInboundAt:1}),false);
});
test('WhatsApp codec supports explicit international 1:1 text only',()=>{
 const out=encodeServiceText({recipient:expected.recipient,text:'رسالة اختبار محلية',callbackId:'outbox_local_1'});
 assert.equal(out.to,expected.recipient);assert.equal(out.text.preview_url,false);
 for(const recipient of ['01012345678','201012345678','+0201012345678','group:x',null])assert.throws(()=>encodeServiceText({recipient,text:'x',callbackId:'id'}));
 for(const text of ['',[],{},'a'.repeat(4097),'x\0'])assert.throws(()=>encodeServiceText({recipient:expected.recipient,text,callbackId:'id'}));
});
test('WhatsApp API acceptance never asserts delivery or safe resend',()=>{
 const valid={messaging_product:'whatsapp',messages:[{id:expected.providerMessageId}]};
 assert.deepEqual(decodeAcceptance({httpStatus:200,body:valid}),{state:'accepted',providerMessageId:expected.providerMessageId,retrySafe:false});
 for(const input of [{transportFailed:true},{httpStatus:200,body:{}},{httpStatus:200,body:[]},{httpStatus:200,body:{...valid,messages:[{},{}]}},{httpStatus:500,body:{error:{code:1}}},{httpStatus:408,body:{error:{code:1}}}])assert.deepEqual(decodeAcceptance(input),{state:'unknown',retrySafe:false});
 assert.equal(decodeAcceptance({httpStatus:400,body:{error:{code:100}}}).state,'rejected');
});
test('WhatsApp receipts tolerate duplicates and ordering without downgrading delivery',()=>{
 let state={state:'accepted'};
 for(const status of ['read','sent','delivered','read'])state=reduceReceipt(state,receipt(status),expected);
 assert.equal(state.state,'read');
 const conflict=reduceReceipt(state,receipt('failed'),expected);assert.equal(conflict.state,'read');assert.equal(conflict.conflict,true);
 const recovered=reduceReceipt({state:'failed'},receipt('delivered'),expected);assert.equal(recovered.state,'delivered');assert.equal(recovered.conflict,true);
});
test('WhatsApp receipt cannot cross message/recipient or silently accept BSUID-only shape',()=>{
 for(const bad of [{id:'wamid.other'},{recipient_id:'201099999999'},{recipient_id:undefined,recipient_user_id:'US.123'},{status:'played'},{timestamp:42},{timestamp:'NaN'}]){
  assert.equal(reduceReceipt({state:'accepted'},receipt('delivered',bad),expected).state,'held');
 }
});

test('receipt state cannot be reused for a different outbound message',()=>{assert.equal(reduceReceipt({state:'accepted',providerMessageId:'wamid.different'},receipt('delivered'),expected).state,'held');});

test('receipt contradiction remains sticky through duplicate and reordered callbacks',()=>{
 for(const sequence of [['read','failed','read','sent','delivered'],['failed','delivered','delivered','read','sent'],['delivered','failed','sent','read']]){
  let s={state:'accepted'},seen=false;
  for(const status of sequence){s=reduceReceipt(s,receipt(status),expected);seen ||= s.conflict===true;if(seen)assert.equal(s.conflict,true,sequence.join(','));}
 }
});

test('held receipt does not erase an established contradiction',()=>{assert.equal(reduceReceipt({state:'read',conflict:true},receipt('played'),expected).conflict,true);});

test('held or invalid current state cannot become failed from a matched callback',()=>{
 for(const state of ['held','unknown','prepared','toString','__proto__',null]){
  let s={state,conflict:true,reason:'original-hold'};
  for(const status of ['failed','delivered','read','sent']){s=reduceReceipt(s,receipt(status),expected);assert.equal(s.state,'held');assert.equal(s.conflict,true);}
  assert.ok(s.holdReason);
 }
});
