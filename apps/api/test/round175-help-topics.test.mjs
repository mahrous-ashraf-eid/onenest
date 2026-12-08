import {test} from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import {spawnSync} from 'node:child_process';
import {createApp} from '../src/server.mjs';

test('seven source-grounded help topics have localized steps, working links and playable local tours',async()=>{
 const app=createApp({userByToken:async()=>null});await new Promise(r=>app.listen(0,'127.0.0.1',r));let browser;
 try{
  const base='http://127.0.0.1:'+app.address().port;
  browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
  const p=await browser.newPage();await p.setViewport({width:1280,height:950});await p.goto(base);
  await p.evaluate(()=>{document.querySelector('#authView').classList.add('hidden');document.querySelector('#dashView').classList.remove('hidden');showView('help');});
  assert.equal(await p.$$eval('.helpTopic',e=>e.length),7);
  const topics=await p.$$eval('.helpTopic',es=>es.map(e=>({id:e.dataset.helpTopic,steps:e.querySelectorAll('li').length,views:[...e.querySelectorAll('button[data-view]')].map(b=>b.dataset.view)})));
  for(const t of topics){assert.ok(t.steps>=4);for(const v of t.views)assert.ok(await p.$('#view-'+v),v);}
  const whole=await p.$eval('#helpTopics',e=>e.textContent);assert.match(whole,/5 إلى 480/);assert.match(whole,/موافقة مستقلة/);assert.match(whole,/ICS/);assert.match(whole,/200/);assert.match(whole,/اختر الخدمة أولًا/);assert.match(whole,/المجمعة حسب اليوم/);
  for(const t of topics){
   if(t.id==='catalog')continue;
   await p.$eval('[data-help-topic="'+t.id+'"]',e=>{e.open=true;const v=e.querySelector('video');v.preload='metadata';v.load();});
   await p.waitForFunction(id=>document.querySelector('[data-help-topic="'+id+'"] video').readyState>=1,{},t.id);
   const state=await p.$eval('[data-help-topic="'+t.id+'"] video',e=>({duration:e.duration,controls:e.controls,source:e.querySelector('source').src}));
   assert.ok(state.duration>=20&&state.duration<22);assert.ok(state.controls);assert.ok(state.source.startsWith(base+'/help/'));
   await p.$eval('[data-help-topic="'+t.id+'"] video',async e=>{e.muted=true;await e.play();});
   await p.waitForFunction(id=>document.querySelector('[data-help-topic="'+id+'"] video').currentTime>0,{},t.id);
   await p.$eval('[data-help-topic="'+t.id+'"]',e=>{e.querySelector('video').pause();e.open=false;});
  }
  await p.$eval('[data-help-topic="catalog"]',e=>{e.open=true;const v=e.querySelector('video');v.preload='metadata';v.load();});
  await p.waitForFunction(()=>document.querySelector('[data-help-topic="catalog"] video').readyState>=1);
  assert.equal(await p.$eval('[data-help-topic="catalog"] video',e=>Math.round(e.duration)),40);
  await p.$eval('[data-help-topic="catalog"] video',async e=>{e.muted=true;await e.play();});
  await p.waitForFunction(()=>document.querySelector('[data-help-topic="catalog"] video').currentTime>0);
  await p.$eval('[data-help-topic="catalog"] video',e=>{e.pause();e.scrollIntoView({block:'center',behavior:'instant'});});await p.screenshot({path:'/downloads/round176-booking-help-desktop.png'});
  await p.$eval('[data-help-topic="setup"]',e=>{e.open=true;e.scrollIntoView({block:'start'});});
  await p.waitForFunction(()=>!document.getAnimations().some(a=>a.playState==='running'));await p.screenshot({path:'/downloads/round175-help-desktop-ar.png'});
  await p.$eval('[data-help-topic="orders"] button[data-view="orders"]',e=>{e.closest('details').open=true;e.click();});
  assert.equal(await p.$eval('#view-orders',e=>e.classList.contains('hidden')),false);
  await p.evaluate(()=>{showView('help');hdApplyLang('en');});
  assert.equal(await p.$$eval('.helpTopic',e=>e.length),7);assert.match(await p.$eval('#helpTopics',e=>e.textContent),/not independent shopper consent/);
  await p.setViewport({width:390,height:844});await p.waitForFunction(()=>getComputedStyle(document.querySelector('#navWrap')).visibility==='hidden');await p.$eval('[data-help-topic="catalog"]',e=>{e.open=true;e.scrollIntoView({block:'start'});});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await p.screenshot({path:'/downloads/round175-help-mobile-en.png'});
  await p.evaluate(()=>{hdApplyLang('ar');hdApplyTheme('dark');});await p.$eval('[data-help-topic="channels"]',e=>{e.open=true;e.scrollIntoView({block:'start'});});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await p.waitForFunction(()=>!document.getAnimations().some(a=>a.playState==='running'));await p.screenshot({path:'/downloads/round175-help-mobile-ar-dark.png'});
 }finally{await browser?.close();app.closeAllConnections?.();await new Promise(r=>app.close(r));}
});

// The generator must refuse these modes before importing or booting the database.
test('help tour generator refuses production and external database configuration before boot',()=>{
 const script=new URL('../scripts/build-help-tours.mjs',import.meta.url);
 for(const [extra,expected] of [[{NODE_ENV:'production'},'Production mode is forbidden'],[{DATABASE_URL:'postgres://invalid.local/fixture'},'External databases are forbidden']]){
  const env={...process.env};delete env.NODE_ENV;delete env.DATABASE_URL;Object.assign(env,extra);
  const result=spawnSync(process.execPath,[script.pathname],{env,encoding:'utf8',timeout:5000});
  assert.equal(result.status,1);assert.ok(result.stderr.includes(expected));
  assert.ok(!result.stderr.includes('bootDb'));
 }
});

test('booking walkthrough generator refuses production and external databases before boot',()=>{
 const script=new URL('../scripts/build-booking-help.mjs',import.meta.url);
 for(const extra of [{NODE_ENV:'production'},{DATABASE_URL:'postgres://invalid.local/fixture'}]){
  const env={...process.env};delete env.NODE_ENV;delete env.DATABASE_URL;Object.assign(env,extra);
  const result=spawnSync(process.execPath,[script.pathname],{env,encoding:'utf8',timeout:5000});
  assert.equal(result.status,1);assert.ok(result.stderr.includes('Only disposable local development mode is allowed'));
 }
});
