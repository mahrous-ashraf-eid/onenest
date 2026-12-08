import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
process.env.PG_PORT='5574';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
test('mobile goods and service setup use only relevant fields and persist exact kind data',async()=>{
 const pools=await bootDb({fresh:true,owner:true});const repo=new Repo(pools);const app=createApp(repo);let browser;
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 try{
  const s=await repo.signup({email:'setup164@synthetic.test',password:'password123',businessName:'متجر تجريبي'});
  browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});const p=await browser.newPage();await p.setViewport({width:390,height:844});
  await p.goto('http://127.0.0.1:'+app.address().port);await p.evaluate(s=>{sessionStorage.setItem('wk_token',s.token);sessionStorage.setItem('wk_tenant',s.tenantId);},s);await p.reload({waitUntil:'networkidle0'});await p.evaluate(()=>{showView('products');hdApplyTheme('dark');});
  const state=()=>p.evaluate(()=>({stock:!document.querySelector('#pStockField').classList.contains('hidden'),duration:!document.querySelector('#pDurationField').classList.contains('hidden'),stockDisabled:document.querySelector('#pStock').disabled,durationDisabled:document.querySelector('#pDuration').disabled,overflow:document.documentElement.scrollWidth>innerWidth}));
  assert.deepEqual(await state(),{stock:true,duration:false,stockDisabled:false,durationDisabled:true,overflow:false});
  await p.type('#pTitle','قميص تجريبي');await p.type('#pPrice','125.50');await p.type('#pStock','7');await p.click('[data-action="addProduct"]');await p.waitForFunction(()=>document.querySelector('#prodList').textContent.includes('قميص تجريبي'));
  await p.select('#pKind','service');assert.deepEqual(await state(),{stock:false,duration:true,stockDisabled:true,durationDisabled:false,overflow:false});
  await p.$eval('#pTitle',e=>e.value='جلسة تجريبية');await p.$eval('#pPrice',e=>e.value='80');await p.type('#pDuration','30');
  await p.evaluate(()=>document.querySelector('#pTitle').scrollIntoView({block:'start'}));await new Promise(r=>setTimeout(r,400));await p.screenshot({path:'/downloads/round164-ar-mobile-service.png',fullPage:false});
  await p.click('[data-action="addProduct"]');await p.waitForFunction(()=>document.querySelector('#prodList').textContent.includes('جلسة تجريبية'));
  const rows=(await pools.adminPool.query('select title,kind,stock,price::float8 price,duration_minutes duration from products order by price desc')).rows;
  assert.equal(rows.length,2);assert.equal(rows[0].kind,'goods');assert.equal(rows[0].stock,7);assert.equal(rows[0].price,125.5);assert.equal(rows[1].kind,'service');assert.equal(rows[1].stock,0);assert.equal(rows[1].duration,30);
  assert.ok(await p.$eval('#prodList',e=>e.textContent.includes('30')));assert.equal(await p.$$eval('#prodList input',els=>els.length),1);
  await p.select('#pKind','goods');assert.deepEqual(await state(),{stock:true,duration:false,stockDisabled:false,durationDisabled:true,overflow:false});assert.equal(await p.$eval('#pStock',e=>e.value),'7');
  await p.evaluate(()=>hdApplyLang('en'));assert.equal(await p.$eval('#pMsg',e=>e.textContent),'Product added');assert.equal(await p.$eval('.thresholdField span',e=>e.textContent),'Alert threshold');await p.evaluate(()=>document.querySelector('#pTitle').scrollIntoView({block:'start'}));await new Promise(r=>setTimeout(r,300));await p.$eval('#pTitle',e=>e.value='');await p.$eval('#pPrice',e=>e.value='');await p.screenshot({path:'/downloads/round164-en-mobile-goods.png',fullPage:false});
  assert.equal(await p.$eval('#pStockField span',e=>e.textContent),'Stock');assert.equal(await p.$eval('#pDuration',e=>e.disabled),true);
  await p.$eval('.thresholdField input',e=>e.value='3');await p.evaluate(()=>document.querySelector('[data-action="setThreshold"]').click());await p.waitForFunction(()=>document.querySelector('#pMsg').textContent.includes('3'));await p.evaluate(()=>hdApplyLang('ar'));assert.ok(await p.$eval('#pMsg',e=>e.textContent.includes('3')&&!e.textContent.includes('threshold')));
  await p.setViewport({width:320,height:844});await p.evaluate(()=>document.querySelector('.thresholdField').scrollIntoView({block:'center'}));await new Promise(r=>setTimeout(r,300));await p.screenshot({path:'/downloads/round165-ar-mobile-threshold.png',fullPage:false});assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await p.evaluate(()=>{localizedMsg('pMsg','thNow',true,{n:37});logout();hdApplyLang('en');});
  assert.equal(await p.$eval('#pMsg',e=>e.textContent),'');assert.equal(await p.$eval('#pStock',e=>e.value),'');
  const next=await repo.signup({email:'setup164-next@synthetic.test',password:'password123',businessName:'Next identity'});
  await p.evaluate(async s=>{authGen++;clearSensitiveState();token=s.token;tenantId=s.tenantId;sessionStorage.setItem('wk_token',s.token);sessionStorage.setItem('wk_tenant',s.tenantId);await enterDash();hdApplyLang('ar');},next);
  assert.equal(await p.$eval('#pMsg',e=>e.textContent),'');assert.equal(await p.$eval('#ciMsg',e=>e.textContent),'');
  await p.evaluate(()=>{localizedMsg('pMsg','thNow',true,{n:19});authGen++;clearSensitiveState();hdApplyLang('en');});
  assert.equal(await p.$eval('#pMsg',e=>e.textContent),'');

 }finally{await browser?.close();app.closeAllConnections?.();await new Promise(r=>app.close(r));await pools.stop();}
});
