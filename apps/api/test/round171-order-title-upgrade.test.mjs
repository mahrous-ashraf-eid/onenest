import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test} from 'node:test';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import {cp,rm,symlink,mkdir} from 'node:fs/promises';
process.env.PG_PORT='5580';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const stage='/tmp/onenest-r171-upgrade-app';
test('upgrade preserves legacy fingerprint and unknown title; fresh capture is immutable and tenant-bound',async()=>{
 await rm(stage,{recursive:true,force:true});await mkdir(stage,{recursive:true});
 for(const name of ['src','migrations'])await cp(new URL('../'+name,import.meta.url).pathname,stage+'/'+name,{recursive:true});
 await cp(new URL('../package.json',import.meta.url).pathname,stage+'/package.json');
 await rm(stage+'/migrations/112_order_product_title.sql');await rm(stage+'/migrations/113_order_identity_epoch.sql');
 await symlink(new URL('../../../node_modules',import.meta.url).pathname,stage+'/node_modules','dir');
 let p,app,browser;let tenant,pid,legacy,before;
 try{
  const{bootDb}=await import(stage+'/src/db.mjs');const{Repo}=await import(stage+'/src/repo.mjs');
  p=await bootDb({fresh:true,owner:true});const repo=new Repo(p);
  const s=await repo.signup({email:'upgrade171@synthetic.test',password:'synthetic-password171',businessName:'Upgrade'});tenant=s.tenantId;
  pid='p_legacy171';legacy='ord_171171171171171171';
  await p.adminPool.query('insert into products(id,tenant_id,title,price,stock) values($1,$2,$3,30,5)',[pid,tenant,'Current title, original unknown']);
  await p.adminPool.query("insert into orders(id,tenant_id,product_id,qty,customer_name,phone,governorate,status,unit_price,shipping,total) values($1,$2,$3,1,'Synthetic','01012345678','القاهرة','summary',30,60,90)",[legacy,tenant,pid]);
  await p.adminPool.query("insert into orders(id,tenant_id,product_id,qty,customer_name,phone,governorate,status,unit_price,shipping,total) values('ord_181818181818181818',$1,$2,1,'Synthetic','01012345678','القاهرة','summary',30,60,90)",[tenant,pid]);
  before=(await p.adminPool.query('select terms_fingerprint from orders where id=$1',[legacy])).rows[0].terms_fingerprint;
  await p.stop();p=null;
  const current=await import('../src/db.mjs');p=await current.bootDb({fresh:false,owner:true});
  assert.deepEqual((await p.adminPool.query('select product_title_snapshot title,terms_fingerprint fp from orders where id=$1',[legacy])).rows[0],{title:null,fp:before});
  // Status/payment writes must not launder the current title into legacy history.
  await p.adminPool.query("update orders set notes='after upgrade',product_title_snapshot='forged' where id=$1",[legacy]);
  assert.equal((await p.adminPool.query('select product_title_snapshot from orders where id=$1',[legacy])).rows[0].product_title_snapshot,null);
  const fresh='ord_272727272727272727';
  await p.adminPool.query("insert into orders(id,tenant_id,product_id,qty,customer_name,phone,governorate,status,unit_price,shipping,total,product_title_snapshot) values($1,$2,$3,1,'Synthetic','01012345678','القاهرة','summary',30,60,90,'forged')",[fresh,tenant,pid]);
  assert.equal((await p.adminPool.query('select product_title_snapshot from orders where id=$1',[fresh])).rows[0].product_title_snapshot,'Current title, original unknown');
  await p.adminPool.query("update products set title='Renamed current title' where id=$1",[pid]);
  await p.adminPool.query("update orders set product_title_snapshot='forged' where id=$1",[fresh]);
  assert.equal((await p.adminPool.query('select product_title_snapshot from orders where id=$1',[fresh])).rows[0].product_title_snapshot,'Current title, original unknown');
  const pid2='p_new171';await p.adminPool.query("insert into products(id,tenant_id,title,price,stock) values($1,$2,'Replacement product',30,5)",[pid2,tenant]);
  const fp=(await p.adminPool.query('select terms_fingerprint from orders where id=$1',[fresh])).rows[0].terms_fingerprint;
  await p.adminPool.query('update orders set product_id=$1 where id=$2',[pid2,fresh]);
  const moved=(await p.adminPool.query('select product_title_snapshot title,terms_fingerprint fp from orders where id=$1',[fresh])).rows[0];assert.equal(moved.title,'Replacement product');assert.notEqual(moved.fp,fp);
  // Returning to the original ID after its rename must never revive prior consent.
  await p.adminPool.query('update orders set product_id=$1 where id=$2',[pid,fresh]);
  const returned=(await p.adminPool.query('select product_title_snapshot title,terms_fingerprint fp,product_identity_revision rev from orders where id=$1',[fresh])).rows[0];
  assert.equal(returned.title,'Renamed current title');assert.notEqual(returned.fp,fp);assert.notEqual(returned.fp,moved.fp);
  await p.adminPool.query('update orders set product_id=$1 where id=$2',[pid2,fresh]);
  assert.notEqual((await p.adminPool.query('select terms_fingerprint from orders where id=$1',[fresh])).rows[0].terms_fingerprint,moved.fp);
  // Unknown-title legacy A -> B -> A also cannot revive the old fingerprint.
  const legacyChanged='ord_181818181818181818';
  await p.adminPool.query('update orders set product_id=$1 where id=$2',[pid2,legacyChanged]);
  await p.adminPool.query('update orders set product_id=$1 where id=$2',[pid,legacyChanged]);
  const legacyReturned=(await p.adminPool.query('select product_title_snapshot title,terms_fingerprint fp from orders where id=$1',[legacyChanged])).rows[0];
  assert.equal(legacyReturned.title,'Renamed current title');assert.notEqual(legacyReturned.fp,before);
  assert.equal((await p.adminPool.query('select product_title_snapshot from orders where id=$1',[legacy])).rows[0].product_title_snapshot,null);
  // Product rename writer and capture share a product row lock. The captured title
  // is whichever version committed before capture, never a later history rewrite.
  const lock=await p.adminPool.connect();await lock.query('begin');await lock.query("update products set title='Concurrent committed name' where id=$1",[pid2]);
  const inserting=p.adminPool.query("insert into orders(id,tenant_id,product_id,qty,customer_name,phone,governorate,status,unit_price,shipping,total) values('ord_373737373737373737',$1,$2,1,'Synthetic','01012345678','القاهرة','summary',30,60,90)",[tenant,pid2]);
  await new Promise(r=>setTimeout(r,50));await lock.query('commit');lock.release();await inserting;
  assert.equal((await p.adminPool.query("select product_title_snapshot from orders where id='ord_373737373737373737'")).rows[0].product_title_snapshot,'Concurrent committed name');
  const {Repo:CurrentRepo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
  const login=await new CurrentRepo(p).login({email:'upgrade171@synthetic.test',password:'synthetic-password171'});
  app=createApp(new CurrentRepo(p));await new Promise(r=>app.listen(0,'127.0.0.1',r));
  browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
  const page=await browser.newPage();await page.setViewport({width:390,height:844});await page.goto('http://127.0.0.1:'+app.address().port);
  await page.evaluate(({token,tenant})=>{sessionStorage.setItem('wk_token',token);sessionStorage.setItem('wk_tenant',tenant);},{token:login.token,tenant});
  await page.reload({waitUntil:'networkidle0'});
  await page.evaluate(async legacy=>{showView('orders');await loadOrders();const i=lastOrders.findIndex(o=>o.id===legacy);await toggleOrderDetails(i);document.querySelector('#odx'+i).scrollIntoView({block:'start'});},legacy);
  assert.ok(await page.evaluate(()=>document.querySelector('#orderList').textContent.includes('اسم المنتج وقت الطلب غير مسجل')));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await new Promise(r=>setTimeout(r,400));const panel=await page.$('.odDetails[data-open="1"]');assert.ok(panel);await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:'/downloads/round171-legacy-order-ar-full.png',fullPage:true});const arBox=await panel.boundingBox();await page.screenshot({path:'/downloads/round171-legacy-order-ar.png',clip:arBox,captureBeyondViewport:true});
  await page.evaluate(()=>hdApplyLang('en'));await new Promise(r=>setTimeout(r,300));const enPanel=await page.$('.odDetails[data-open="1"]');await page.evaluate(()=>scrollTo(0,0));const enBox=await enPanel.boundingBox();await page.screenshot({path:'/downloads/round171-legacy-order-en.png',clip:enBox,captureBeyondViewport:true});
 }finally{await browser?.close();app?.closeAllConnections?.();if(app)await new Promise(r=>app.close(r));await p?.stop();}
});
