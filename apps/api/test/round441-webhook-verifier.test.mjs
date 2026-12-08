import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {offlineWebhookVerifier} from '../src/offline-webhook-verifier.mjs';
const secret='synthetic-verifier-secret',revision='11111111-1111-4111-8111-111111111111';
const sign=body=>'sha256='+createHmac('sha256',secret).update(body).digest('hex');
const make=(resolve=async({purpose,channelId})=>({purpose,channelId,revision,secret}))=>offlineWebhookVerifier({resolve});
const input=(body=Buffer.from('{}'),purpose='meta-delivery')=>({body,purpose,channelId:'chn_fixture',signature:sign(body)});
for(const purpose of ['meta-delivery','store-delivery'])test(purpose+' parity for every split of accepted UTF8 fixtures including BOM and surrogate-looking JSON',async()=>{
 const verify=make();
 for(const text of ['{}','{"body":"محمود 🛍️"}','\ufeff{"body":"اختبار"}','{"body":"\\ud800"}',JSON.stringify({body:'\ud800'})]) {
  const original=Buffer.from(text);
  for(let i=0;i<=original.length;i++) {
   const bytes=Buffer.concat([original.subarray(0,i),original.subarray(i)]);
   const decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
   assert.deepEqual(Buffer.from(decoded,'utf8'),original);
   assert.equal(sign(bytes),'sha256='+createHmac('sha256',secret).update(decoded,'utf8').digest('hex'));
   assert.deepEqual(await verify(input(bytes,purpose)),{state:'verified',verified:true,purpose,channelId:'chn_fixture',configRevision:revision});
   assert.deepEqual(bytes,original,'caller Buffer not wiped');
  }
 }
});
test('invalid UTF8 and size reject before resolver; encoded lone surrogate rejected',async()=>{
 let calls=0;const verify=make(async()=>{calls++;throw Error(secret);});
 for(const body of [Buffer.from([0xc3,0x28]),Buffer.from([0xed,0xa0,0x80]),Buffer.alloc(0),Buffer.alloc(102401)]) assert.equal((await verify(input(body))).state,'denied');
 assert.equal(calls,0);
 assert.equal((await make()(input(Buffer.alloc(102400,32)))).state,'verified');
});
test('signature exact lowercase format parity, changed body and wrong secret deny',async()=>{
 const verify=make(),base=input();
 for(const signature of ['',base.signature.toUpperCase(),'SHA256='+base.signature.slice(7),'sha256='+base.signature.slice(7).toUpperCase(),'sha256='+ '0'.repeat(64),null,base.signature+'x']) assert.equal((await verify({...base,signature})).state,'denied');
 assert.equal((await verify({...base,body:Buffer.from('{ }')})).state,'denied');
 assert.equal((await make(async({purpose,channelId})=>({purpose,channelId,revision,secret:secret+'wrong'}))(base)).state,'denied');
});
test('input snapshot copied before resolver await; no result secret, computed HMAC or raw errors',async()=>{
 let release;const waiting=new Promise(r=>release=r);const body=Buffer.from('{}'),base=input(body);
 const pending=make(async({purpose,channelId})=>{await waiting;return{purpose,channelId,revision,secret};})(base);
 body.fill(120);base.signature='bad';base.channelId='other';release();
 assert.equal((await pending).state,'verified');
 for(const resolve of [async()=>{throw Error(secret);},async()=>undefined,async()=>({secret}),async()=>({purpose:'store-delivery',channelId:'chn_fixture',secret,revision}),async()=>({purpose:'meta-delivery',channelId:'chn_fixture',secret,revision:'bad'})]) {
  const out=await make(resolve)(input());assert.equal(out.state,'unavailable');
  assert.ok(!JSON.stringify(out).includes(secret));assert.ok(!JSON.stringify(out).includes(sign(Buffer.from('{}'))));
 }
 assert.deepEqual(await make(async()=>null)(input()),{state:'denied',verified:false,reason:'not-current'});
});
test('purpose/channel/input types bounded and resolver not a default',async()=>{
 assert.throws(()=>offlineWebhookVerifier(),/invalid-verifier-resolver/);let calls=0;
 const verify=make(async()=>{calls++;return null;});
 for(const change of [{purpose:'decrypt'},{channelId:'../fixture'},{channelId:'a'.repeat(41)},{body:'{}'},{body:new Uint8Array([1])}])assert.equal((await verify({...input(),...change})).state,'denied');
 assert.equal(calls,0);
});

test('resolver row from another channel denies verified result even with same key and revision',async()=>{
 const verify=make(async({purpose})=>({purpose,channelId:'chn_other',revision,secret}));
 const out=await verify(input());
 assert.deepEqual(out,{state:'unavailable',verified:false,reason:'resolver-unavailable'});
 assert.ok(!JSON.stringify(out).includes('chn_other'));
});
