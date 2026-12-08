import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5870';process.env.PG_DATA_DIR='/tmp/on-rt2-pg';process.env.AI_PROVIDER='mock';process.env.MFA_REQUIRED='1';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
let pools,srv,B;
const call=async(m,p,{tok,body}={})=>{const r=await fetch(B+p,{method:m,headers:{...(tok?{authorization:'Bearer '+tok}:{}),'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});let j=null;try{j=await r.json()}catch{}return{s:r.status,j};};
before(async()=>{pools=await bootDb({fresh:true,owner:true});srv=createApp(new Repo(pools),{rateLimitMax:100000});await new Promise(r=>srv.listen(0,'127.0.0.1',r));B='http://127.0.0.1:'+srv.address().port;});
after(async()=>{srv.closeAllConnections?.();srv.close();await pools.stop();});
const PLATFORM=[['GET','/api/platform/tenants'],['GET','/api/platform/topups'],['GET','/api/platform/pricing'],['PUT','/api/platform/pricing'],['GET','/api/platform/revenue'],['GET','/api/platform/prompts'],['PUT','/api/platform/prompts'],['POST','/api/platform/operations/reconcile'],['POST','/api/platform/topups/top_x/approve'],['POST','/api/platform/topups/top_x/reject']];
test('owner console: nobody gets in without the operator account + MFA; operator cannot read store data; merchants cannot reach it',async()=>{
  const op=(await call('POST','/api/signup',{body:{email:'owner@x.com',password:'Passw0rd!x1',businessName:'Owner'}})).j;
  const mer=(await call('POST','/api/signup',{body:{email:'mer@x.com',password:'Passw0rd!x1',businessName:'Mer'}})).j;
  await pools.adminPool.query("update users set is_platform_admin=true where email='owner@x.com'");
  for(const [m,p] of PLATFORM){
    const body=m==='GET'?undefined:{};
    assert.ok([401,403].includes((await call(m,p,{body})).s),'anon '+m+p);
    assert.equal((await call(m,p,{tok:mer.token,body})).s,403,'merchant '+m+p);
    const adm=await call(m,p,{tok:op.token,body});assert.equal(adm.s,403,'admin without MFA '+m+p);assert.equal(adm.j?.mfaEnrollRequired,true);
  }
  // signup/login payloads cannot create or elevate an operator
  const evil=(await call('POST','/api/signup',{body:{email:'evil@x.com',password:'Passw0rd!x1',businessName:'E',is_platform_admin:true,role:'admin',isPlatformAdmin:true}})).j;
  for(const [m,p] of PLATFORM)assert.equal((await call(m,p,{tok:evil.token,body:m==='GET'?undefined:{}})).s,403,'evil '+m+p);
  // operator account is not a skeleton key into a store's data
  for(const tail of ['/orders','/products','/credits','/customers','/store'])assert.ok([401,403,404].includes((await call('GET','/api/tenants/'+mer.tenantId+tail,{tok:op.token})).s),'operator into store '+tail);
  // store owner cannot enroll MFA as an operator, cannot approve own top-up
  assert.equal((await call('POST','/api/mfa/enroll',{tok:mer.token})).s,403);
  // brute-forced/forged tokens
  for(const t of ['Bearer '+op.token,op.token.slice(0,-1)+'x',op.token+'0',op.token.toUpperCase(),'  '+op.token])assert.ok([401,403].includes((await call('GET','/api/platform/tenants',{tok:t})).s),'forged token');
  // logout kills the session
  const l=(await call('POST','/api/login',{body:{email:'mer@x.com',password:'Passw0rd!x1'}})).j;assert.equal((await call('POST','/api/logout',{tok:l.token,body:{}})).s<300,true);assert.equal((await call('GET','/api/me',{tok:l.token})).s,401);
  // admin page itself leaks no data without a session
  const pg=await fetch(B+'/admin.html');const html=await pg.text();assert.ok(!/owner@x\.com|mer@x\.com/.test(html));
});
