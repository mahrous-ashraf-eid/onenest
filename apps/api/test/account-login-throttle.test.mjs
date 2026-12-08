// F6 local mitigation: per-account failed-login throttle (spoofed/rotating IPs cannot bypass it).
import test from 'node:test';import assert from 'node:assert/strict';
process.env.PG_PORT='5577';process.env.PG_DATA_DIR='/tmp/wakeel-acct-throttle-pg';process.env.AI_PROVIDER='mock';process.env.ACCOUNT_FAIL_MAX='5';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
test('account locked after repeated failures even from different IPs; right password works before the limit',async()=>{
  const pools=await bootDb({fresh:true,owner:true});const server=createApp(new Repo(pools),{rateLimitMax:100000,trustProxy:true});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const B='http://127.0.0.1:'+server.address().port;
  const post=(p,b,ip)=>fetch(B+p,{method:'POST',headers:{'content-type':'application/json',...(ip?{'x-forwarded-for':ip}:{})},body:JSON.stringify(b)});
  try{
    assert.equal((await post('/api/signup',{email:'v@x.com',password:'Passw0rd!x1',businessName:'V'})).status,201);
    assert.equal((await post('/api/login',{email:'v@x.com',password:'Passw0rd!x1'},'1.1.1.1')).status,200);
    for(let i=0;i<5;i++)assert.equal((await post('/api/login',{email:'V@x.com',password:'bad'+i},'2.2.2.'+i)).status,401);
    assert.equal((await post('/api/login',{email:'v@x.com',password:'Passw0rd!x1'},'3.3.3.3')).status,429);
    assert.equal((await post('/api/login',{email:'other@x.com',password:'bad'},'3.3.3.3')).status,401);
  }finally{await new Promise(r=>server.close(r));await pools.stop();}
});
