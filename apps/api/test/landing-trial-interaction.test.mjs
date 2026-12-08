import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
process.env.PG_PORT='5557';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');

// Landing demo-store trial: free-text chat over fixtures, chips, tabs, quota, trial orders.
test('landing trial: shopper journey works in the real page, honestly labeled',async()=>{
 const pools=await bootDb({fresh:true,owner:true});const repo=new Repo(pools);const server=createApp(repo,{rateLimitMax:10000});
 await new Promise(r=>server.listen(8907,'127.0.0.1',r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 try{
  for(const dir of ['rtl','ltr']){
   const p=await b.newPage();
   await p.setViewport({width:1280,height:900,deviceScaleFactor:1});
   await p.goto('http://127.0.0.1:8907/landing.html'+(dir==='ltr'?'?lang=en':''),{waitUntil:'networkidle0'});
   const ar=dir==='rtl';
   const lastMsg=()=>p.evaluate(()=>document.querySelector('#trialMessages').lastElementChild.textContent);
   const quota=()=>p.evaluate(()=>document.getElementById('trialQuota').textContent);
   // intro labels fixed rules, not live AI
   const intro=await p.evaluate(()=>document.querySelector('#trialMessages').firstElementChild.textContent);
   assert.match(intro,ar?/قواعد ثابتة/:/fixed rules/,dir+': intro labels fixed rules');
   // type a free-text price question
   await p.type('#trialInput',ar?'بكام الهودي؟':'hoodie price?');
   const msgCount=()=>p.evaluate(()=>document.querySelectorAll('#trialMessages p').length);
   const before=await msgCount();
   await p.click('#trialSend');
   await p.waitForFunction(n=>document.querySelectorAll('#trialMessages p').length>n,{timeout:5000},before);
   assert.match(await lastMsg(),/500/,dir+': price answer from catalog');
   assert.match(await quota(),ar?/رسايل متبقية/:/messages left/,dir+': quota visible');
   // order via chips
   await p.evaluate(()=>[...document.querySelectorAll('#trialActions button')].find(b=>/order|[اأ]طلب/i.test(b.textContent)).click());await wait(300);
   await p.evaluate(()=>[...document.querySelectorAll('#trialActions button')].find(b=>/هودي|hoodie/i.test(b.textContent)).click());await wait(300);
   await p.evaluate(()=>[...document.querySelectorAll('#trialActions button')].find(b=>/^(قطعتين|Two)$/.test(b.textContent)).click());await wait(300);
   await p.evaluate(()=>[...document.querySelectorAll('#trialActions button')].find(b=>/بيانات وهمية مكتملة|Complete fictional details/.test(b.textContent)).click());await wait(300);
   assert.match(await lastMsg(),ar?/لا تنشئ طلبًا حقيقيًا/:/does not create a real order/,dir+': consent labeled');
   await p.evaluate(()=>[...document.querySelectorAll('#trialActions button')].find(b=>/[اأ]وافق|agree/i.test(b.textContent)).click());await wait(300);
   assert.match(await lastMsg(),/TRIAL-0001/,dir+': trial order id');
   // orders tab shows it
   await p.click('#trialTabOrders');await wait(200);
   const orders=await p.evaluate(()=>document.getElementById('trialOrders').textContent);
   assert.match(orders,/TRIAL-0001/,dir+': orders tab lists the trial order');
   assert.match(await p.evaluate(()=>document.querySelector('#trialPanelOrders .hd-sub[data-i18n]').textContent),ar?/لا تُحفظ ولا تُرسل/:/never saved or sent/,dir+': orders tab honest note');
   // products tab renders the same fixtures and can route back into chat
   await p.click('#trialTabProducts');await wait(200);
   const cards=await p.evaluate(()=>[...document.querySelectorAll('.trial-product')].map(c=>c.textContent));
   assert.equal(cards.length,5,dir+': five demo products');
   assert.ok(cards.some(c=>ar?c.includes('مش متاح دلوقتي'):c.includes('Unavailable now')),dir+': unavailable product marked');
   await p.evaluate(()=>document.querySelector('.trial-product .hd-btn:not(.primary)').click());await wait(300);
   assert.equal(await p.evaluate(()=>document.getElementById('trialPanelChat').hidden),false,dir+': ask routes back to chat');
   assert.match(await lastMsg(),/500/,dir+': product ask answered in chat');
   // chat log never contains raw HTML injection from user text
   await p.type('#trialInput','<img src=x onerror=alert(1)>');
   const beforeX=await msgCount();
   await p.click('#trialSend');
   await p.waitForFunction(n=>document.querySelectorAll('#trialMessages p').length>n,{timeout:5000},beforeX);
   assert.equal(await p.evaluate(()=>document.querySelectorAll('#trialMessages img').length),0,dir+': user text rendered as text');
   await p.close();
  }
 }finally{await b.close();server.closeAllConnections?.();await new Promise(r=>server.close(r));await pools.stop();}
});
