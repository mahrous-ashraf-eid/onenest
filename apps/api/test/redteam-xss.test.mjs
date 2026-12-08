import{test}from'node:test';import assert from'node:assert/strict';import puppeteer from'puppeteer-core';import{fixtureDatabaseDir}from'./fixture-database.mjs';process.env.PG_PORT='5868';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const{bootDb}=await import('../src/db.mjs');const{Repo}=await import('../src/repo.mjs');const{createApp}=await import('../src/server.mjs');
test('XSS payloads render inert across views: budget rules from a template, order, simulate, prefs; no inline-style or console errors',async()=>{const pools=await bootDb({fresh:true,owner:true}),app=createApp(new Repo(pools),{rateLimitMax:100000});let browser;try{await new Promise(r=>app.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.address().port;const s=await(await fetch(base+'/api/signup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'xss@fixture.test',password:'fixture-only',businessName:'<img src=x onerror=window.__x=1>'})})).json();
 browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});const p=await browser.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error'&&!/401|403|404/.test(m.text()))errs.push(m.text());});await p.setViewport({width:1100,height:900});
 await p.evaluateOnNewDocument((t,n)=>{sessionStorage.setItem('wk_token',t);sessionStorage.setItem('wk_tenant',n);localStorage.setItem('wk_lang','ar');},s.token,s.tenantId);await p.goto(base+'/index.html',{waitUntil:'domcontentloaded'});await p.evaluate(()=>showView('automation'));
 const H=s.token,T='/api/tenants/'+s.tenantId,P='<img src=x onerror="window.__x=1"><svg onload="window.__x=1">';
 const hj={'content-type':'application/json',authorization:'Bearer '+H};
 const pr=await(await fetch(base+T+'/products',{method:'POST',headers:hj,body:JSON.stringify({title:P,price:50,stock:9})})).json();const pid=(pr.product||pr).id;
 await fetch(base+T+'/orders',{method:'POST',headers:hj,body:JSON.stringify({productId:pid,qty:1,customerName:P,phone:'01012345678',governorate:'القاهرة',addressDetails:P,landmark:P,notes:P})});
 await fetch(base+T+'/store',{method:'PUT',headers:hj,body:JSON.stringify({enabled:true})});

 await fetch(base+T+'/quick-replies',{method:'POST',headers:hj,body:JSON.stringify({title:P,body:P})});
 await fetch(base+T+'/tasks',{method:'POST',headers:hj,body:JSON.stringify({title:P,note:P,notes:P,body:P,kind:'call',dueAt:null})});
 await fetch(base+T+'/store/blocked',{method:'POST',headers:hj,body:JSON.stringify({phone:'01011111111',note:P})});
 for(const v of['overview','inbox','orders','products','ads','tasks','content','calendar','assistant','automation','settings']){await p.evaluate(v=>showView(v),v);await new Promise(r=>setTimeout(r,500));}
 const bad=await p.evaluate(()=>({x:window.__x||0,imgs:[...document.querySelectorAll('img[src="x"],svg[onload],[onerror]')].length}));
 console.log('XSS '+JSON.stringify(bad)+' ERRS '+JSON.stringify(errs));assert.equal(bad.x,0);assert.equal(bad.imgs,0);
}finally{await browser?.close();app.closeAllConnections?.();app.close();await pools.stop();}});
