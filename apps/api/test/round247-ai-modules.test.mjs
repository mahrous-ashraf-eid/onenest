import{test,before,after}from'node:test';import assert from'node:assert/strict';import{fixtureDatabaseDir}from'./fixture-database.mjs';process.env.PG_PORT='5679';process.env.PG_DATA_DIR=fixtureDatabaseDir();const{bootDb}=await import('../src/db.mjs');const{Repo}=await import('../src/repo.mjs');const{createApp}=await import('../src/server.mjs');let pools,server,base;before(async()=>{pools=await bootDb({fresh:true,owner:true});server=createApp(new Repo(pools));await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port});after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await pools.stop()});const call=async(path,token,body)=>{const r=await fetch(base+path,{method:body?'PUT':'GET',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,data:await r.json()}};const signup=async email=>{const r=await fetch(base+'/api/signup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password:'fixture-only',businessName:'متجر'})});return r.json()};

test('AI knowledge modules validate, isolate tenants, and keep global prompts unchanged',async()=>{
 const a=await signup('module-owner@fixture.test'),b=await signup('module-other@fixture.test'),root='/api/tenants/'+a.tenantId;
 assert.equal((await call(root+'/ai-modules',null)).status,401);
 assert.equal((await call(root+'/ai-modules',b.token)).status,404);
 const list=await call(root+'/ai-modules',a.token);assert.equal(list.status,200);assert.equal(list.data.modules.length,13);assert.equal(list.data.executionEnabled,false);
 for(const[key,instruction]of [['voice','VOICE_ONLY_247'],['shipping','SHIP_ONLY_247'],['studio_analysis','STUDIO_ONLY_247']]){
  const r=await call(root+'/ai-modules/'+key,a.token,{instruction});assert.equal(r.status,200);assert.equal(r.data.modules.find(m=>m.key===key).instruction,instruction);
 }
 for(const instruction of [null,[],{},'x'.repeat(2001),'a'+String.fromCharCode(0)])assert.equal((await call(root+'/ai-modules/voice',a.token,{instruction})).status,400);
 for(const key of ['unknown','constructor','__proto__'])assert.equal((await call(root+'/ai-modules/'+key,a.token,{instruction:'bad'})).status,400);
 assert.equal((await call(root+'/prompts',a.token)).data.merchantInstruction,'');
 assert.equal((await call(root+'/ai-modules/voice',a.token,{instruction:''})).status,200);
});
test('sales module knowledge reaches reply context below fixed safety, but studio text never leaks to replies',async()=>{
 const a=await signup('module-context@fixture.test'),root='/api/tenants/'+a.tenantId;
 for(const[key,instruction]of [['voice','VOICE_CONTEXT_247'],['shipping','SHIPPING_CONTEXT_247'],['studio_analysis','STUDIO_CONTEXT_EXCLUDED_247']])assert.equal((await call(root+'/ai-modules/'+key,a.token,{instruction})).status,200);
 const post=async(path,body,token,extra={})=>{const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify(body)});const d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d;};
 const ch=await post(root+'/channels',{name:'Fixture'},a.token);
 await post('/api/channels/'+ch.channel.id+'/inbound',{customerName:'Fixture shopper',body:'مرحبا',eventId:'modules-247'},null,{'x-channel-key':ch.secret});
 const conv=(await call(root+'/inbox/conversations',a.token)).data.conversations[0];
 const reply=await post(root+'/inbox/conversations/'+conv.id+'/suggest',{},a.token);
 assert.match(reply.suggestion.systemPromptUsed,/VOICE_CONTEXT_247/);assert.match(reply.suggestion.systemPromptUsed,/SHIPPING_CONTEXT_247/);assert.doesNotMatch(reply.suggestion.systemPromptUsed,/STUDIO_CONTEXT_EXCLUDED_247/);assert.ok(reply.suggestion.systemPromptUsed.indexOf('VOICE_CONTEXT_247')>100);
});
test('AI knowledge editing requires settings permission, not inbox membership',async()=>{
 const a=await signup('module-perm-owner@fixture.test'),b=await signup('module-perm-member@fixture.test'),root='/api/tenants/'+a.tenantId;
 const r=await fetch(base+root+'/members',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+a.token},body:JSON.stringify({email:'module-perm-member@fixture.test',sections:['inbox']})});assert.equal(r.status,201);
 assert.equal((await call(root+'/ai-modules',b.token)).status,403);assert.equal((await call(root+'/ai-modules/voice',b.token,{instruction:'no'})).status,403);
});
