// Real local Chrome smoke. No external URL is allowed. All identity/customer data is synthetic.
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
process.env.PG_PORT ||= '5460';process.env.PG_DATA_DIR ||= '/tmp/wakeel-shopper-browser-pg';
const {bootDb}=await import('../src/db.mjs');
const {Repo}=await import('../src/repo.mjs');
const {createApp}=await import('../src/server.mjs');
const {ShopperSandbox,MockMessageAdapter}=await import('../src/shopper-sandbox.mjs');
const {default:puppeteer}=await import('puppeteer-core');
const dir=process.env.PROOF_DIR || '/downloads/shopper-proof';await mkdir(dir,{recursive:true});
const pools=await bootDb({fresh:true,owner:true});
class ControlledMessages extends MockMessageAdapter {
 fail=false;
 async send(...args){if(this.fail)throw new Error('local test fault');return super.send(...args);}
}
const messages=new ControlledMessages(pools.appPool);
const app=createApp(new Repo(pools),{shopperSandbox:new ShopperSandbox(pools.appPool,{messages}),rateLimitMax:1000});
await new Promise(r=>app.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage']});
 const page=await browser.newPage();await page.setViewport({width:1440,height:1100,deviceScaleFactor:1});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setRequestInterception(true);
 let pauseConfirm=null;
 page.on('request',r=>{
  const u=new URL(r.url());
  if(u.hostname==='127.0.0.1'){
   if(u.pathname.endsWith('/confirm')&&pauseConfirm){const pause=pauseConfirm;pauseConfirm=null;pause(r);}
   else r.continue();
  }else if(u.protocol==='data:')r.continue();else r.abort();
 });
 await page.goto(`http://127.0.0.1:${app.address().port}/sandbox-shopper.html`,{waitUntil:'networkidle0'});
 await page.click('#start');await page.waitForFunction(()=>!document.getElementById('quote').disabled);
 await page.click('#quote');await page.waitForFunction(()=>!document.getElementById('summary').hidden);
 assert.equal(await page.$eval('#confirm',e=>e.disabled),true);
 assert.equal(await page.$eval('#stock',e=>e.textContent),'٥');
 await page.screenshot({path:dir+'/01-summary-desktop.png',fullPage:true});
 await page.setViewport({width:390,height:844,deviceScaleFactor:1});
 await page.screenshot({path:dir+'/02-summary-mobile.png',fullPage:true});
 await page.click('#consent');
 let resumeConfirm;
 const paused=new Promise(ready=>{pauseConfirm=r=>{resumeConfirm=()=>r.continue();ready();};});
 await page.click('#confirm');await paused;
 await page.evaluate(()=>document.getElementById('quote').click());resumeConfirm();
 await page.waitForFunction(()=>!document.getElementById('dispatch').disabled);
 assert.equal((await pools.adminPool.query('select count(*)::int as n from sf_orders')).rows[0].n,1,'overlapping quote during confirmation ignored');
 assert.equal(await page.$eval('#stock',e=>e.textContent),'٣');
 await page.click('#dispatch');
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('#notifications li')).filter(e=>e.textContent.includes('قُبل')).length===2);
 await page.setViewport({width:1440,height:1100,deviceScaleFactor:1});
 await page.screenshot({path:dir+'/03-confirmed-desktop.png',fullPage:true});
 await page.setViewport({width:390,height:844,deviceScaleFactor:1});
 await page.screenshot({path:dir+'/04-confirmed-mobile.png',fullPage:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow on mobile');
 // A second synthetic order exercises the actual failure and merchant retry UI.
 messages.fail=true;
 await page.click('#quote');await page.waitForFunction(()=>!document.getElementById('summary').hidden);
 await page.click('#consent');await page.click('#confirm');
 await page.waitForFunction(()=>!document.getElementById('dispatch').disabled);
 for(let i=0;i<3;i++){
  await pools.adminPool.query('update sf_outbox set next_attempt_at=now()');
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/dispatch')),page.click('#dispatch')]);
  if(i<2)await page.waitForFunction(()=>!document.getElementById('dispatch').disabled);
 }
 await page.waitForFunction(()=>document.querySelectorAll('#notifications button').length===2);
 assert.equal(await page.$eval('#stock',e=>e.textContent),'١');
 await page.setViewport({width:1440,height:1100,deviceScaleFactor:1});
 await page.screenshot({path:dir+'/05-notification-attention.png',fullPage:true});
 messages.fail=false;
 for(let remaining=1;remaining>=0;remaining--){
  await page.click('#notifications button');
  await page.waitForFunction(n=>document.querySelectorAll('#notifications button').length===n,{},remaining);
 }
 await page.click('#dispatch');
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('#notifications li')).filter(e=>e.textContent.includes('قُبل')).length===2);
 assert.equal(await page.$eval('#stock',e=>e.textContent),'١','retry must not deduct inventory again');
 await page.screenshot({path:dir+'/06-notification-recovered.png',fullPage:true});
 page.once('dialog',dialog=>dialog.accept());await page.click('#erase');
 await page.waitForFunction(()=>document.getElementById('merchantState').textContent.includes('تم تنقيح'));
 assert.equal(await page.$eval('#address',e=>e.value),'');
 const redacted=await pools.adminPool.query('select delivery_address,shopper_id,confirmation_hash from sf_orders');
 assert.ok(redacted.rows.every(r=>r.delivery_address==='[erased]'&&r.shopper_id==='[erased]'&&!r.confirmation_hash));
 await page.screenshot({path:dir+'/07-shopper-data-erased.png',fullPage:true});
 assert.deepEqual(errors,[],'no browser errors');
 const evidence={sandbox:true,externalRequestsAllowed:false,explicitConsentRequired:true,overlappingActionBlocked:true,stockBefore:5,stockAfter:3,mockNotifications:2,mobileHorizontalOverflow:false,attentionUiVerified:true,manualRetryAccepted:true,erasureUiVerified:true,stockAfterSecondOrderAndRetry:1,browserErrors:errors};
 await writeFile(dir+'/browser-evidence.json',JSON.stringify(evidence,null,2));console.log(evidence);console.log('Screenshots: '+dir);
}finally{await browser?.close();app.closeAllConnections();await new Promise(r=>app.close(r));await pools.stop();}
