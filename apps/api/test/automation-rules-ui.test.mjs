import{test}from'node:test';import assert from'node:assert/strict';import puppeteer from'puppeteer-core';import{fixtureDatabaseDir}from'./fixture-database.mjs';process.env.PG_PORT='5861';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const{bootDb}=await import('../src/db.mjs');const{Repo}=await import('../src/repo.mjs');const{createApp}=await import('../src/server.mjs');
test('automation: budget rules from a template, order, simulate, prefs; no inline-style or console errors',async()=>{const pools=await bootDb({fresh:true,owner:true}),app=createApp(new Repo(pools),{rateLimitMax:100000});let browser;try{await new Promise(r=>app.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.address().port;const s=await(await fetch(base+'/api/signup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'aurui@fixture.test',password:'fixture-only',businessName:'AUR'})})).json();
 browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});const p=await browser.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error'&&!/401|403|404/.test(m.text()))errs.push(m.text());});await p.setViewport({width:1100,height:900});
 await p.evaluateOnNewDocument((t,n)=>{sessionStorage.setItem('wk_token',t);sessionStorage.setItem('wk_tenant',n);localStorage.setItem('wk_lang','ar');},s.token,s.tenantId);await p.goto(base+'/index.html',{waitUntil:'domcontentloaded'});await p.evaluate(()=>showView('automation'));
 await p.waitForSelector('[data-aur="tpl"]');
 for(const k of['stop_loss','scale_up']){await p.click(`[data-aur="tpl"][data-k="${k}"]`);await p.waitForSelector('#aurName');await p.click('[data-aur="save"]');await p.waitForFunction(n=>document.querySelectorAll('.aurRule').length===n,{},k==='stop_loss'?1:2);}
 for(let i=0;i<2;i++){await p.evaluate(i=>document.querySelectorAll('[data-aur="toggle"]')[i].click(),i);await p.waitForFunction(i=>document.querySelectorAll('[data-aur="toggle"]')[i].getAttribute('aria-pressed')==='true',{},i);}
 await p.waitForFunction(()=>[...document.querySelectorAll('[data-aur="toggle"]')].every(b=>b.getAttribute('aria-pressed')==='true'));
 await p.evaluate(()=>document.querySelectorAll('[data-aur="up"]')[1].click());await p.waitForFunction(()=>document.querySelector('.aurRule b').textContent.includes('زوّد'));
 await p.type('#aurS0n','حملة الجمعة');await p.type('#aurS0s','900');await p.type('#aurS0r','9');await p.type('#aurS0b','1000');await p.$eval('#aurS0w',e=>{e.value='last3d'});
 await p.evaluate(()=>{});await p.click('[data-aur="sim"]');await p.waitForFunction(()=>document.querySelectorAll('.aurDecision').length===1);
 assert.match(await p.$eval('.aurDecision',e=>e.textContent),/حملة الجمعة/);
 await p.click('#aurBal');await p.type('#aurBalAmt','500');await p.click('[data-aur="savePrefs"]');await p.waitForFunction(()=>/اتحفظت الإعدادات/.test(document.getElementById('aurMsg').textContent));
 await p.screenshot({path:'/tmp/qa/auto-rules.png',fullPage:true});
 assert.equal(await p.$$eval('#autoBudget [style]',e=>e.length),0,'no inline styles (CSP)');assert.deepEqual(errs,[]);
}finally{await browser?.close();app.closeAllConnections?.();app.close();await pools.stop();}});
