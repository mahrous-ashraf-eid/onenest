// Real local UI actions with synthetic data. Edited silent still walkthrough, not continuous recording.
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
if(process.env.NODE_ENV==='production'||process.env.DATABASE_URL)throw Error('Only disposable local development mode is allowed');
process.env.PG_PORT='5588';process.env.PG_DATA_DIR='/tmp/onenest-booking-help176-pg';process.env.AI_PROVIDER='mock';
const{bootDb}=await import('../src/db.mjs');const{Repo}=await import('../src/repo.mjs');const{createApp}=await import('../src/server.mjs');
const pools=await bootDb({fresh:true,owner:true}),app=createApp(new Repo(pools),{rateLimitMax:10000});
await new Promise(r=>app.listen(0,'127.0.0.1',r));let browser;
const out=new URL('../../web/public/help/',import.meta.url).pathname,frames='/tmp/onenest-booking-help176-frames';await mkdir(frames,{recursive:true});
try{
 browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});const p=await browser.newPage();await p.setViewport({width:1100,height:900});
 const base='http://127.0.0.1:'+app.address().port;await p.goto(base+'/index.html?tab=signup',{waitUntil:'networkidle0'});
 const fill=async(id,value)=>p.$eval('#'+id,(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));},value);
 const act=async(a)=>p.evaluate(a=>document.querySelector('[data-action="'+a+'"]').click(),a);
 const nav=async(v)=>p.evaluate(v=>showView(v),v);
 async function shot(n,caption,selector){await p.evaluate(({caption,selector})=>{document.querySelector('#tutorialCaption')?.remove();document.querySelector(selector)?.scrollIntoView({block:'center',behavior:'instant'});const e=document.createElement('div');e.id='tutorialCaption';e.textContent=caption;e.style.cssText='position:fixed;bottom:0;left:0;right:0;padding:20px;background:#f5ead8;color:#3d2b1d;text-align:center;font:700 22px Arial;z-index:99999';document.body.append(e);},{caption,selector});await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await p.screenshot({path:frames+'/'+n+'.png'});}
 await fill('suBiz','خدمات شرح توضيحي');await fill('suEmail','booking-help176@synthetic.test');await fill('suPass','synthetic-booking176');await act('doSignup');await p.waitForFunction(()=>!document.querySelector('#dashView').classList.contains('hidden'));
 await nav('products');await p.select('#pKind','service');await fill('pTitle','جلسة شرح محلية');await fill('pPrice','90');await fill('pDuration','30');await shot(0,'١. أضف خدمة: اسم وسعر ومدة، بيانات توضيحية فقط','#pKind');await act('addProduct');await p.waitForFunction(()=>document.querySelector('#prodList').textContent.includes('جلسة شرح محلية'));
 await nav('bookings');await p.waitForFunction(()=>document.querySelector('#bkServiceSel').value&&!document.querySelector('#bkTzCard').classList.contains('hidden'));await shot(1,'٢. اختر الخدمة وراجع المنطقة الزمنية قبل تأكيدها','#bkTzCard');await p.select('#bkTzSel','Africa/Cairo');await act('bkConfirmTz');await p.waitForFunction(()=>document.querySelector('#bkTzCard').classList.contains('hidden'));
 const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'Africa/Cairo',weekday:'short'}).format(new Date(Date.now()+86400000));const day=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(weekday);await p.select('#bkAvDay',String(day));await fill('bkAvFrom','10:00');await fill('bkAvTo','14:00');await shot(2,'٣. اضبط يوم وساعات التوافر للخدمة ثم أضف النافذة','#bkAvDay');await act('bkAddWindow');await p.waitForSelector('#bkSlots [data-action="bkPickSlot"]');await shot(3,'٤. المواعيد مجمعة حسب اليوم، اختر خانة متاحة','#bkSlots');await act('bkPickSlot');await p.waitForFunction(()=>!document.querySelector('#bkBookForm').classList.contains('hidden'));
 await fill('bkName','عميل توضيحي للحجز');await fill('bkPhone','01012345678');await shot(4,'٥. راجع الخانة وبيانات العميل، هذا إدخال التاجر وليس موافقة مستقلة من العميل','#bkBookForm');await act('bkCreate');await p.waitForFunction(()=>document.querySelector('#bkList').textContent.includes('عميل توضيحي للحجز'));await shot(5,'٦. الحجز مسجل بانتظار التأكيد، راجع التفاصيل قبل تأكيده محليًا','#bkList');
 await p.click('#bkList [data-act="confirm"]');await p.waitForFunction(()=>document.querySelector('#bkList [data-act="complete"]'));await shot(6,'٧. تأكيد محلي من التاجر فقط، لا رسالة أو دفع أو تقويم خارجي','#bkList');
 const row=(await pools.adminPool.query('select starts_at,ends_at,status from bookings')).rows;assert.equal(row.length,1);assert.equal(row[0].status,'confirmed');assert.equal((new Date(row[0].ends_at)-new Date(row[0].starts_at))/60000,30);
 await p.reload({waitUntil:'networkidle0'});await nav('bookings');await p.waitForFunction(()=>document.querySelector('#bkList').textContent.includes('عميل توضيحي للحجز'));await shot(7,'٨. بعد إعادة التحميل الحجز محفوظ، راجع السجل والخانات مجددًا','#bkList');
 await writeFile(frames+'/sequence.txt',Array.from({length:8},(_,i)=>`file '${frames}/${i}.png'\nduration 5\n`).join('')+`file '${frames}/7.png'\n`);
 execFileSync('ffmpeg',['-y','-f','concat','-safe','0','-i',frames+'/sequence.txt','-vf','fps=12,format=yuv420p','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','5','-b:v','240k',out+'booking-walkthrough.webm'],{stdio:'pipe'});
 execFileSync('ffmpeg',['-y','-i',frames+'/3.png',out+'booking-walkthrough-poster.png'],{stdio:'pipe'});
 console.log('Booking176: actual signup/service/timezone/availability/slot/manual booking/reload UI actions; one30min local booking. Edited eight five-second stills, no external effects or independent shopper consent proof.');
}finally{await browser?.close();app.closeAllConnections?.();await new Promise(r=>app.close(r));await pools.stop();if(process.env.KEEP_HELP_FRAMES!=='1')await rm(frames,{recursive:true,force:true});}
