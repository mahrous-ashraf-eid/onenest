import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.PG_PORT='5867';process.env.PG_DATA_DIR='/tmp/on-rt-pg';process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
let pools,srv,B;
const call=async(m,p,{tok,body,raw}={})=>{const r=await fetch(B+p,{method:m,headers:{...(tok?{authorization:'Bearer '+tok}:{}),'content-type':'application/json'},body:body===undefined?undefined:(raw?body:JSON.stringify(body))});let j=null;try{j=await r.json()}catch{}return{s:r.status,j};};
before(async()=>{pools=await bootDb({fresh:true,owner:true});srv=createApp(new Repo(pools),{rateLimitMax:100000});await new Promise(r=>srv.listen(0,'127.0.0.1',r));B='http://127.0.0.1:'+srv.address().port;});
after(async()=>{srv.closeAllConnections?.();srv.close();await pools.stop();});
const src=fs.readFileSync(new URL('../src/server.mjs',import.meta.url),'utf8');
const pats=[...new Set([...src.matchAll(/path\.match\(\/\^\\\/api\\\/tenants\\\/\(\[\^\/\]\+\)([^$]*?)\$\//g)].map(m=>m[1]))];
const toPath=(t,tail)=>'/api/tenants/'+t+tail.replace(/\\\//g,'/').replace(/\(\[\^\/\]\+\)/g,'zzz').replace(/\([^)]*\)/g,'x');
test('red-team: tenant isolation and unauthenticated access across every tenant route',async()=>{
  const a=(await call('POST','/api/signup',{body:{email:'a@x.com',password:'Passw0rd!x1',businessName:'A'}})).j;
  const b=(await call('POST','/api/signup',{body:{email:'b@x.com',password:'Passw0rd!x1',businessName:'B'}})).j;
  assert.ok(pats.length>20,'found routes: '+pats.length);
  const bad=[];
  for(const tail of pats){const p=toPath(b.tenantId,tail);
    for(const m of ['GET','POST','PUT','PATCH','DELETE']){
      const anon=await call(m,p,{body:m==='GET'?undefined:{}});
      if(anon.s===200||anon.s===201)bad.push(`ANON ${m} ${p} -> ${anon.s}`);
      if(anon.s>=500)bad.push(`ANON5xx ${m} ${p} -> ${anon.s}`);
      const cross=await call(m,p,{tok:a.token,body:m==='GET'?undefined:{}});
      if(cross.s===200||cross.s===201)bad.push(`CROSS ${m} ${p} -> ${cross.s}`);
      if(cross.s>=500)bad.push(`CROSS5xx ${m} ${p} -> ${cross.s}`);
    }}
  assert.deepEqual(bad,[]);
});
test('red-team: owner vs customer — merchant cannot reach platform routes; tampering',async()=>{
  const a=(await call('POST','/api/signup',{body:{email:'c@x.com',password:'Passw0rd!x1',businessName:'C'}})).j;
  for(const [m,p] of [['GET','/api/platform/tenants'],['GET','/api/platform/topups'],['GET','/api/platform/pricing'],['GET','/api/platform/prompts'],['POST','/api/platform/operations/reconcile']]){
    assert.ok([401,403,404].includes((await call(m,p,{tok:a.token,body:m==='POST'?{}:undefined})).s),p);
    assert.ok([401,403,404].includes((await call(m,p)).s),'anon '+p);}
  // mass assignment: try to become admin / set balance via signup and profile
  const x=(await call('POST','/api/signup',{body:{email:'d@x.com',password:'Passw0rd!x1',businessName:'D',is_platform_admin:true,isPlatformAdmin:true,points:99999,balance:99999}})).j;
  assert.equal((await call('GET','/api/platform/tenants',{tok:x.token})).s>=400,true);
  const me=(await call('GET','/api/me',{tok:x.token})).j;assert.ok(JSON.stringify(me).indexOf('99999')<0);
  // malformed tokens / oversized / weird json
  for(const t of ['x','Bearer','null','../../etc/passwd',"' or 1=1 --",'a'.repeat(5000)])assert.ok([401,403].includes((await call('GET','/api/me',{tok:t})).s),'tok '+t.slice(0,10));
  assert.ok([400,401,413].includes((await call('POST','/api/login',{body:'{bad',raw:true})).s));
  assert.ok([400,401].includes((await call('POST','/api/login',{body:{email:{$ne:1},password:{$ne:1}}})).s));
  assert.ok([400,401].includes((await call('POST','/api/login',{body:{email:"a@x.com' or '1'='1",password:'x'}})).s));
  assert.ok((await call('POST','/api/signup',{body:{email:'e@x.com',password:'1',businessName:'E'}})).s>=400,'weak password');
});
test('red-team: credits, orders, public store, static files, rate abuse',async()=>{
  const a=(await call('POST','/api/signup',{body:{email:'f@x.com',password:'Passw0rd!x1',businessName:'F'}})).j;
  const T='/api/tenants/'+a.tenantId;
  const bal=async()=>JSON.stringify((await call('GET',T+'/credits',{tok:a.token})).j);
  const before0=await bal();
  // topup tampering
  for(const pts of [-500,0,1,500.5,'500','1e9',99999999,null,[500],{a:1}])assert.equal((await call('POST',T+'/credits/topups',{tok:a.token,body:{points:pts}})).s,400,'pts '+JSON.stringify(pts));
  assert.equal((await call('POST',T+'/credits/topups',{tok:a.token,body:{points:500,status:'approved',approved:true}})).s,201);
  const tp=(await call('GET',T+'/credits/topups',{tok:a.token})).j;const tid=(tp.topups||tp.items||[])[0]?.id;
  assert.ok(tid,'topup listed');assert.ok(/pending/.test(JSON.stringify(tp)),'still pending, not self-approved');
  for(const act of ['approve','reject'])assert.ok([401,403,404].includes((await call('POST','/api/platform/topups/'+tid+'/'+act,{tok:a.token,body:{}})).s),'merchant self '+act);
  assert.equal(await bal(),before0,'balance unchanged by tampering');
  // product + order tampering
  const pr=(await call('POST',T+'/products',{tok:a.token,body:{title:'<img src=x onerror=alert(1)>',price:100,stock:5}})).j;const pid=(pr.product||pr).id;assert.ok(pid);
  for(const bad of [{price:-5},{price:'abc'},{price:1e12},{stock:-1},{stock:1.5}])assert.ok((await call('POST',T+'/products',{tok:a.token,body:{title:'x',price:10,stock:1,...bad}})).s>=400,JSON.stringify(bad));
  for(const q of [0,-1,1.5,'2',1e9,null])assert.ok((await call('POST',T+'/orders',{tok:a.token,body:{productId:pid,qty:q,customerName:'n',phone:'01012345678',governorate:'القاهرة',addressDetails:'x'}})).s>=400,'qty '+q);
  // public store: tamper price/qty, honeypot, injection, path
  await call('PUT',T+'/store',{tok:a.token,body:{enabled:true}});
  const cat=await call('GET','/api/store/zz-nonexistent');assert.equal(cat.s,404);
  for(const p of ['/../../etc/passwd','/%2e%2e/%2e%2e/etc/passwd','/..%2fpackage.json','/.env','/server.mjs.bak','/%00'])assert.ok(![200].includes((await call('GET',p)).s)||p==='/%00'&&false,'static '+p);
  const raw=await fetch(B+'/%2e%2e/%2e%2e/src/repo.mjs');assert.notEqual(raw.status,200);const txt=await raw.text();assert.ok(!txt.includes('class Repo'));
  // prototype pollution + huge body
  assert.ok((await call('POST','/api/login',{body:'{"__proto__":{"is_platform_admin":true},"email":"f@x.com","password":"zz"}',raw:true})).s>=400);
  assert.equal({}.is_platform_admin,undefined);
  assert.ok([400,413].includes((await call('POST','/api/signup',{body:JSON.stringify({email:'g@x.com',password:'Passw0rd!x1',businessName:'x'.repeat(3e6)}),raw:true})).s));
  // brute force login rate limit (new server with real limit)
});
test('red-team: login brute force is throttled and XSS in store output is escaped',async()=>{
  const s2=createApp(new Repo(pools));await new Promise(r=>s2.listen(0,'127.0.0.1',r));const B2='http://127.0.0.1:'+s2.address().port;
  try{let hit429=0;for(let i=0;i<40;i++){const r=await fetch(B2+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'nobody@x.com',password:'wrong'+i})});if(r.status===429)hit429++;}
  assert.ok(hit429>0,'login must be rate limited');}finally{s2.closeAllConnections?.();s2.close();}
  const web=fs.readdirSync(new URL('../../web/public/',import.meta.url)).filter(f=>f.endsWith('.js'));
  const uns=[];for(const f of web){const t=fs.readFileSync(new URL('../../web/public/'+f,import.meta.url),'utf8');if(/eval\(|new Function\(|document\.write\(/.test(t))uns.push(f);}
  assert.deepEqual(uns,[],'no eval/document.write in client');
});
test('owner console: pricing is admin-only and read-only',async()=>{
  const op=(await call('POST','/api/signup',{body:{email:'op2@x.com',password:'Passw0rd!x1',businessName:'Op2'}})).j;
  const mer=(await call('POST','/api/signup',{body:{email:'m2@x.com',password:'Passw0rd!x1',businessName:'M2'}})).j;
  await pools.adminPool.query("update users set is_platform_admin=true where email='op2@x.com'");
  assert.equal((await call('GET','/api/platform/pricing',{tok:mer.token})).s,403);
  const r=await call('GET','/api/platform/pricing',{tok:op.token});assert.equal(r.s,200);assert.ok(r.j&&typeof r.j==='object');
  assert.equal((await call('PUT','/api/platform/pricing',{tok:mer.token,body:{kind:'action',key:'caption',points:0.5}})).s,403);
  assert.equal((await call('PUT','/api/platform/pricing',{tok:null,body:{kind:'action',key:'caption',points:0.5}})).s,401);
  for(const bad of [{kind:'action',key:'caption',points:-1},{kind:'action',key:'caption',points:0},{kind:'action',key:'caption',points:1e9},{kind:'action',key:'caption',points:'1'},{kind:'action',key:'caption',points:0.123},{kind:'action',key:'__proto__',points:1},{kind:'action',key:'nope',points:1},{kind:'pack',key:777,egp:5},{kind:'pack',key:500,egp:-1},{kind:'x'}])assert.equal((await call('PUT','/api/platform/pricing',{tok:op.token,body:bad})).s,400,JSON.stringify(bad));
  assert.equal((await call('PUT','/api/platform/pricing',{tok:op.token,body:{kind:'action',key:'caption',points:0.5}})).s,200);
  assert.equal((await call('PUT','/api/platform/pricing',{tok:op.token,body:{kind:'pack',key:500,egp:250}})).s,200);
  const r2=(await call('GET','/api/platform/pricing',{tok:op.token})).j;assert.equal(r2.priceTable.find(x=>x.action==='caption').points,0.5);assert.equal(r2.topupPacks.find(x=>x.points===500).egp,250);
  // the new price is what a store is charged
  const b0=(await call('GET','/api/tenants/'+mer.tenantId+'/credits',{tok:mer.token})).j;
  const cap=await call('POST','/api/tenants/'+mer.tenantId+'/ai/caption',{tok:mer.token,body:{productTitle:'قميص',idempotencyKey:'cap-key-0001'}});
  const b1=(await call('GET','/api/tenants/'+mer.tenantId+'/credits',{tok:mer.token})).j;console.log('CAP',cap.s,JSON.stringify(b0).slice(0,120),JSON.stringify(b1).slice(0,120));
  const rev=await call('GET','/api/platform/revenue',{tok:op.token});assert.equal(rev.s,200);assert.equal((await call('GET','/api/platform/revenue',{tok:mer.token})).s,403);assert.equal(rev.j.pointsUsedLast30Days,0.5,'owner price is what was charged');
  console.log('PRICING '+JSON.stringify(r.j).slice(0,300));
});
test('red-team: IDOR — tenant A cannot touch tenant B objects by id on any route, and B data never appears in A responses',async()=>{
  const a=(await call('POST','/api/signup',{body:{email:'ia@x.com',password:'Passw0rd!x1',businessName:'IA'}})).j;
  const b=(await call('POST','/api/signup',{body:{email:'ib@x.com',password:'Passw0rd!x1',businessName:'SECRETBIZ'}})).j;
  const TB='/api/tenants/'+b.tenantId,TA='/api/tenants/'+a.tenantId;
  const pr=(await call('POST',TB+'/products',{tok:b.token,body:{title:'SECRETPRODUCT',price:77,stock:5}})).j;const pid=(pr.product||pr).id;
  await call('POST',TB+'/orders',{tok:b.token,body:{productId:pid,qty:1,customerName:'SECRETCUSTOMER',phone:'01099999999',governorate:'القاهرة',addressDetails:'SECRETADDR'}});
  await call('POST',TB+'/quick-replies',{tok:b.token,body:{title:'SECRETQR',body:'SECRETQRBODY'}});
  await call('POST',TB+'/tasks',{tok:b.token,body:{title:'SECRETTASK',kind:'task'}});
  const wk=(()=>{const d=new Date();d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7));return d.toISOString().slice(0,10);})();
  await call('POST',TB+'/manual-plans',{tok:b.token,body:{day:wk,caption:'SECRETCAPTION',idempotencyKey:'secret-key-1'}});
  const ids=new Set();const walk=v=>{if(typeof v==='string'){if(/^[a-z]{2,6}_[0-9a-zA-Z]{6,}$/.test(v)||/^[0-9a-f-]{20,}$/.test(v))ids.add(v);}else if(v&&typeof v==='object')Object.values(v).forEach(walk);};
  const patsT=pats.map(t=>t);
  for(const tail of patsT){const p=toPath(b.tenantId,tail);const r=await call('GET',p,{tok:b.token});walk(r.j);}
  for(const x of ['/orders','/products','/customers','/quick-replies','/tasks','/plans','/credits','/credits/topups','/store'])walk((await call('GET',TB+x,{tok:b.token})).j);
  ids.delete(b.tenantId);ids.delete(a.tenantId);
  assert.ok(ids.size>=5,'harvested ids '+ids.size);
  const bad=[];let n=0;
  for(const tail of pats){const slots=(tail.match(/\(\[\^\/\]\+\)/g)||[]).length;
    for(const idv of ids){
      const p=TA+tail.replace(/\\\//g,'/').replace(/\(\[\^\/\]\+\)/g,idv).replace(/\([^)]*\)/g,'x');
      for(const m of ['GET','POST','PUT','PATCH','DELETE']){n++;
        const r=await fetch(B+p,{method:m,headers:{authorization:'Bearer '+a.token,'content-type':'application/json'},body:m==='GET'?undefined:'{}'});const t=await r.text();
        if(/SECRET/.test(t))bad.push('LEAK '+m+' '+p);
        if(r.status>=500)bad.push('5xx '+m+' '+p+' '+r.status);
      }}}
  assert.deepEqual(bad.slice(0,10),[]);console.log('IDOR requests '+n+' ids '+ids.size);
  // A's own responses never carry B markers
  for(const x of ['/orders','/products','/customers','/quick-replies','/tasks','/plans','/store','/credits/topups'])assert.ok(!/SECRET/.test(JSON.stringify((await call('GET',TA+x,{tok:a.token})).j)),'A sees B '+x);
  // public store: A's storefront cannot sell B's product
  await call('PUT',TA+'/store',{tok:a.token,body:{enabled:true}});const slug=(await call('GET',TA+'/store',{tok:a.token})).j?.slug||(await call('GET',TA+'/store',{tok:a.token})).j?.store?.slug;
  if(slug){const r=await call('POST','/api/store/'+slug+'/orders',{body:{productId:pid,qty:1,customerName:'x',phone:'01012345678',governorate:'القاهرة',addressDetails:'y'}});assert.ok(r.s>=400,'cross-tenant store order '+r.s);const cat=await call('GET','/api/store/'+slug);assert.ok(!/SECRET/.test(JSON.stringify(cat.j)));}
});
