import {test} from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import {createApp} from '../src/server.mjs';
function request(server,path,{body,signature,method='POST'}={}) {return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:server.address().port,path,method,headers:{'x-hub-signature-256':signature||'fixture','x-store-signature-256':signature||'fixture'}},res=>{let body='';res.on('data',b=>body+=b);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end(body);});}
test('without offline adapter injection existing route status mapping and UTF8 boundary remain unchanged',async()=>{
 let result={processed:1},calls=[];
 const repo={userByToken:async()=>null,metaWebhookInbound:async(...args)=>{calls.push(args);return result;},storeWebhookInbound:async(...args)=>{calls.push(args);return result;},metaWebhookVerify:async()=>result};
 const server=createApp(repo,{rateLimitMax:1000});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try {
  for(const kind of ['meta','store']) {
   const path='/webhooks/'+kind+'/chn_fixture';
   for(const status of [200,400,401,403,404,429,500]) {
    result=status===200?{processed:1}:{error:status,message:'fixture'};
    const before=calls.length,r=await request(server,path,{body:Buffer.from('{}'),signature:'fixture'});
    assert.equal(r.status,status);assert.equal(calls.length,before+1);assert.equal(calls.at(-1)[1],'{}');assert.equal(calls.at(-1)[2],'fixture');
   }
   const before=calls.length;
   assert.equal((await request(server,path,{body:Buffer.from([0xed,0xa0,0x80])})).status,400);
   assert.equal((await request(server,path,{body:Buffer.alloc(102401)})).status,413);assert.equal(calls.length,before);
   result={processed:1};const bom=Buffer.from('\ufeff{"body":"\\ud800"}');assert.equal((await request(server,path,{body:bom})).status,200);assert.deepEqual(Buffer.from(calls.at(-1)[1]),bom);
  }
  result={challenge:'fixture-challenge'};assert.equal((await request(server,'/webhooks/meta/chn_fixture?hub.mode=subscribe&hub.verify_token=synthetic',{method:'GET'})).body,'fixture-challenge');
  result={error:403,message:'fixture'};assert.equal((await request(server,'/webhooks/meta/chn_fixture',{method:'GET'})).status,403);
 } finally {server.closeAllConnections();await new Promise(r=>server.close(r));}
});
