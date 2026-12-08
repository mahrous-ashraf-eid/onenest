import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5596';process.env.PG_DATA_DIR='/tmp/on-erase-pg';process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
let pools,srv,B;
const call=async(m,p,tok,body)=>{const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',...(tok?{authorization:'Bearer '+tok}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j=null;try{j=JSON.parse(t)}catch{}return{s:r.status,j,t,h:r.headers}};
before(async()=>{pools=await bootDb({fresh:true,owner:true});srv=createApp(new Repo(pools),{rateLimitMax:100000,storeOrderLimit:1000});await new Promise(r=>srv.listen(0,'127.0.0.1',r));B='http://127.0.0.1:'+srv.address().port;});
after(async()=>{srv.closeAllConnections?.();srv.close();await pools.stop();});
const PW='Passw0rd!x1';
const mk=async(email)=>(await call('POST','/api/signup',null,{email,password:PW,businessName:email})).j;
const count=async(t,tid)=>Number((await pools.adminPool.query(`select count(*) c from ${t} where tenant_id=$1`,[tid])).rows[0].c);
test('export and erase account',async()=>{
  const a=await mk('er-a@x.com'),b=await mk('er-b@x.com'),m=await mk('er-m@x.com');
  const root=`/api/tenants/${a.tenantId}`;
  assert.equal((await call('POST',root+'/members',a.token,{email:'er-m@x.com',sections:['orders']})).s,201);
  const p=(await call('POST',root+'/products',a.token,{title:'هودي',price:650,stock:5})).j;const pid=p.id||p.product?.id;
  await call('PUT',root+'/store',a.token,{slug:'er-shop',enabled:true});
  assert.equal((await call('POST','/api/store/er-shop/orders',null,{productId:pid,qty:1,customerName:'منى',phone:'01012345678',governorate:'القاهرة',addressDetails:'شارع 1 مبنى 2'})).s,200);
  await call('POST',`/api/tenants/${b.tenantId}/products`,b.token,{title:'other',price:1,stock:1});
  // export: owner only, no secrets, has the order and product
  assert.equal((await call('GET',root+'/export',m.token)).s,403);
  assert.equal((await call('GET',root+'/export',b.token)).s,404);
  assert.equal((await call('GET',root+'/export')).s,401);
  const ex=await call('GET',root+'/export',a.token);assert.equal(ex.s,200);
  assert.match(ex.h.get('content-disposition'),/attachment/);
  assert.ok(ex.j.data.products.length===1&&ex.j.data.orders.length===1);
  assert.ok(!ex.t.includes('password_hash')&&!ex.t.includes(b.tenantId));
  // erase: bad inputs
  assert.equal((await call('POST','/api/account/erase',a.token,{password:PW})).s,400);
  assert.equal((await call('POST','/api/account/erase',a.token,{password:'wrong-pass-1',confirm:'احذف حسابي'})).s,401);
  assert.equal((await call('POST','/api/account/erase',null,{password:PW,confirm:'احذف حسابي'})).s,401);
  assert.ok(await count('products',a.tenantId)===1);
  // erase for real
  const er=await call('POST','/api/account/erase',a.token,{password:PW,confirm:'احذف حسابي'});assert.equal(er.s,200,er.t);
  assert.deepEqual(er.j.erasedTenants,[a.tenantId]);
  for(const t of ['products','orders','conversations','inbox_messages','store_settings','memberships'])assert.equal(await count(t,a.tenantId),0,t);
  assert.equal((await pools.adminPool.query("select count(*) c from tenants where id=$1",[a.tenantId])).rows[0].c,'0');
  assert.equal((await pools.adminPool.query("select count(*) c from users where email='er-a@x.com'")).rows[0].c,'0');
  assert.equal((await call('POST','/api/login',null,{email:'er-a@x.com',password:PW})).s,401);
  assert.equal((await call('GET','/api/me',a.token)).s,401);
  assert.equal((await call('GET','/api/store/er-shop')).s,404);
  // others untouched
  assert.equal(await count('products',b.tenantId),1);
  assert.equal((await call('GET','/api/me',m.token)).s,200);
  assert.equal((await call('GET',`/api/tenants/${b.tenantId}/products`,b.token)).s,200);
  // triggers are back on
  const tg=(await pools.adminPool.query("select tgenabled from pg_trigger where tgname in ('fixture_snapshot_immutable','fixture_report_immutable')")).rows;
  assert.ok(tg.length===2&&tg.every(x=>x.tgenabled==='O'));
});
test('operators cannot erase themselves here; unrelated user session cannot erase another',async()=>{
  const op=await mk('er-op@x.com');await pools.adminPool.query("update users set is_platform_admin=true where email='er-op@x.com'");
  assert.equal((await call('POST','/api/account/erase',op.token,{password:PW,confirm:'احذف حسابي'})).s,403);
  const u1=await mk('er-u1@x.com'),u2=await mk('er-u2@x.com');
  // function-level: wrong session for the user is refused
  const bad=await pools.appPool.query("select erase_account($1,$2)",[u2.userId||'x','nope']).then(()=>'ran',e=>e.message);
  assert.match(bad,/invalid session/);
  assert.equal(await count('memberships',u1.tenantId),1);
});
