import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5593';process.env.PG_DATA_DIR='/tmp/on-mfa-pg';process.env.AI_PROVIDER='mock';process.env.MFA_REQUIRED='1';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
const {hotp}=await import('../src/totp.mjs');
let pools,srv,B;
const call=async(m,p,{tok,body}={})=>{const r=await fetch(B+p,{method:m,headers:{...(tok?{authorization:'Bearer '+tok}:{}),'content-type':'application/json'},body:body?JSON.stringify(body):undefined});let j=null;try{j=await r.json()}catch{}return{s:r.status,j}};
before(async()=>{pools=await bootDb({fresh:true,owner:true});srv=createApp(new Repo(pools),{rateLimitMax:100000});await new Promise(r=>srv.listen(0,'127.0.0.1',r));B='http://127.0.0.1:'+srv.address().port;});
after(async()=>{srv.closeAllConnections?.();srv.close();await pools.stop();});
const code=(secret,d=0)=>hotp(secret,Math.floor(Date.now()/30000)+d);
test('operator MFA: enroll, gate, verify, replay, wrong code, non-operator',async()=>{
  const op=(await call('POST','/api/signup',{body:{email:'op@x.com',password:'Passw0rd!x1',businessName:'Op'}})).j;
  const nb=(await call('POST','/api/signup',{body:{email:'shop@x.com',password:'Passw0rd!x1',businessName:'Shop'}})).j;
  await pools.adminPool.query("update users set is_platform_admin=true where email='op@x.com'");
  // required but not enrolled: platform routes are blocked, mfa routes open
  const blocked=await call('GET','/api/platform/tenants',{tok:op.token});
  assert.equal(blocked.s,403);assert.equal(blocked.j.mfaEnrollRequired,true);
  // normal merchants are not affected and cannot enroll
  assert.equal((await call('GET',`/api/tenants/${nb.tenantId}/products`,{tok:nb.token})).s,200);
  assert.equal((await call('POST','/api/mfa/enroll',{tok:nb.token})).s,403);
  const en=(await call('POST','/api/mfa/enroll',{tok:op.token}));assert.equal(en.s,200);assert.match(en.j.otpauth,/^otpauth:\/\/totp\//);
  const sec=en.j.secret;
  // secret is encrypted at rest
  const row=(await pools.adminPool.query("select secret_enc from user_mfa")).rows[0].secret_enc;assert.ok(!row.includes(sec));
  assert.equal((await call('POST','/api/mfa/confirm',{tok:op.token,body:{code:'000000'}})).s,401);
  const c1=code(sec);
  assert.equal((await call('POST','/api/mfa/confirm',{tok:op.token,body:{code:c1}})).s,200);
  assert.notEqual((await call('GET','/api/platform/tenants',{tok:op.token})).s,403);
  // new login session is gated until verified
  const l2=(await call('POST','/api/login',{body:{email:'op@x.com',password:'Passw0rd!x1'}})).j;
  const g=await call('GET','/api/platform/tenants',{tok:l2.token});assert.equal(g.s,403);assert.equal(g.j.mfaRequired,true);
  assert.equal((await call('GET','/api/me',{tok:l2.token})).s,200);
  // replay of the already-used code is refused, wrong code refused
  assert.equal((await call('POST','/api/mfa/verify',{tok:l2.token,body:{code:c1}})).s,401);
  assert.equal((await call('POST','/api/mfa/verify',{tok:l2.token,body:{code:'abc'}})).s,401);
  assert.equal((await call('POST','/api/mfa/verify',{tok:l2.token,body:{code:code(sec,1)}})).s,200);
  assert.notEqual((await call('GET','/api/platform/tenants',{tok:l2.token})).s,403);
  // enrolling again once enabled is refused
  assert.equal((await call('POST','/api/mfa/enroll',{tok:l2.token})).s,409);
});
test('verify attempts are rate limited',async()=>{
  const u=(await call('POST','/api/signup',{body:{email:'op2@x.com',password:'Passw0rd!x1',businessName:'Op2'}})).j;
  await pools.adminPool.query("update users set is_platform_admin=true where email='op2@x.com'");
  await call('POST','/api/mfa/enroll',{tok:u.token});
  let last=0;for(let i=0;i<12;i++)last=(await call('POST','/api/mfa/confirm',{tok:u.token,body:{code:'111111'}})).s;
  assert.equal(last,429);
});
