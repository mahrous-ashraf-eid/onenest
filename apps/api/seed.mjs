// shared seed + screenshot helper: node seed.mjs <tag> ; shots of key views at 3 sizes
import puppeteer from 'puppeteer-core';import fs from 'node:fs';
process.env.PG_PORT='5586';process.env.PG_DATA_DIR='/tmp/on-seed-pg';process.env.AI_PROVIDER='mock';
const tag=process.argv[2]||'before';const out='/downloads/redesign-'+tag;fs.mkdirSync(out,{recursive:true});
const {bootDb}=await import('./src/db.mjs');const {Repo}=await import('./src/repo.mjs');const {createApp}=await import('./src/server.mjs');
const pools=await bootDb({fresh:true,owner:true});const server=createApp(new Repo(pools),{rateLimitMax:100000});
await new Promise(r=>server.listen(8954,'127.0.0.1',r));const base='http://127.0.0.1:8954';
const api=async(m,p,tok,b)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(tok?{authorization:'Bearer '+tok}:{})},body:b?JSON.stringify(b):undefined});return r.json().catch(()=>({}))};
const s=await api('POST','/api/signup',null,{email:'shop@x.com',password:'Passw0rd!x1',businessName:'مُريح للملابس'});const T=s.tenantId;
for(const [t,p,st] of [['هودي أسود',650,20],['تيشيرت أبيض',320,40]])await api('POST',`/api/tenants/${T}/products`,s.token,{title:t,price:p,stock:st});
let n=0;for(const [c,b] of [['سارة','بكام الهودي الأسود؟'],['كريم','عايز تيشيرت أبيض مقاس L'],['منى','الشحن لطنطا بكام؟']])await api('POST',`/api/tenants/${T}/inbox/simulate`,s.token,{customerName:c,body:b,eventId:'seed'+(++n)});
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});const wait=ms=>new Promise(r=>setTimeout(r,ms));
const sizes=[['desk',1280,800],['tab',820,1100],['mob',390,844]];const errs=[];
for(const [nm,w,h] of sizes){const p=await b.newPage();p.on('pageerror',e=>errs.push(nm+' '+e.message));await p.setViewport({width:w,height:h});
 await p.evaluateOnNewDocument((tok,ten)=>{sessionStorage.setItem('wk_token',tok);sessionStorage.setItem('wk_tenant',ten);localStorage.setItem('wk_lang','ar');},s.token,T);
 await p.goto(base+'/index.html',{waitUntil:'networkidle0'});await wait(500);
 for(const v of ['overview','inbox','comments','assistant']){
  await p.evaluate(v=>{const bt=[...document.querySelectorAll('[data-action="showView"][data-view="'+v+'"]')].find(x=>x.offsetParent!==null)||document.querySelector('[data-action="showView"][data-view="'+v+'"]');bt&&bt.click()},v);await wait(700);
  if(v==='inbox'){await p.evaluate(()=>document.querySelector('[data-action="openConversation"]')?.click());await wait(900);}
  await p.screenshot({path:`${out}/${nm}-${v}.png`,fullPage:true});}
 await p.close();}
console.log('errs',JSON.stringify(errs));
await b.close();server.closeAllConnections?.();server.close();await pools.stop();process.exit(0);
