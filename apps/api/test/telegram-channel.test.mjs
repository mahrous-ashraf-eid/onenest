import{test}from'node:test';import assert from'node:assert/strict';import{telegramStatus,sendTelegram}from'../src/telegram-channel.mjs';
const TOK='123456789:'+'A'.repeat(35),env={TELEGRAM_ENABLED:'1',TELEGRAM_BOT_TOKEN:TOK,TELEGRAM_CHAT_ID:'123456'};
test('telegram: off by default, never calls network, status never shows token',async()=>{
 let calls=0;const f=async()=>{calls++;return{ok:true,json:async()=>({ok:true})};};
 assert.equal((await sendTelegram('hi',{env:{},fetchImpl:f})).reason,'disabled');assert.equal((await sendTelegram('hi',{env:{...env,TELEGRAM_ENABLED:'0'},fetchImpl:f})).reason,'disabled');
 assert.equal((await sendTelegram('hi',{env:{TELEGRAM_ENABLED:'1',TELEGRAM_BOT_TOKEN:'bad'},fetchImpl:f})).reason,'not_configured');assert.equal(calls,0);
 assert.ok(!JSON.stringify(telegramStatus(env)).includes(TOK));assert.equal(telegramStatus(env).ready,true);
});
test('telegram: sends once, truncates, scrubs token from errors',async()=>{
 let seen;const ok=async(u,o)=>{seen={u,b:JSON.parse(o.body)};return{ok:true,json:async()=>({ok:true})};};
 assert.equal((await sendTelegram('x'.repeat(9000),{env,fetchImpl:ok})).sent,true);assert.equal(seen.b.text.length,4000);assert.equal(seen.b.chat_id,'123456');
 const bad=async()=>{throw new Error('boom '+TOK)};const r=await sendTelegram('hi',{env,fetchImpl:bad});assert.equal(r.sent,false);assert.ok(!JSON.stringify(r).includes(TOK));
 const rej=async()=>({ok:false,status:401,json:async()=>({ok:false,description:'Unauthorized '+TOK})});const r2=await sendTelegram('hi',{env,fetchImpl:rej});assert.equal(r2.reason,'telegram_rejected');assert.ok(!JSON.stringify(r2).includes(TOK));
 assert.equal((await sendTelegram('  ',{env,fetchImpl:ok})).reason,'empty');
});
