import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import puppeteer from 'puppeteer-core';
import {NABIH_SALES_PLAYBOOK} from '../src/sales-playbook.mjs';
process.env.PG_PORT='5565';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.RATE_LIMIT_MAX='10000';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');
let pools,app,base,browser,s,conv,stub,captured;
const post=async(p,b)=>{const r=await fetch(base+p,{method:'POST',headers:{'content-type':'application/json',...(s?{authorization:'Bearer '+s.token}:{})},body:JSON.stringify(b)});return r.json();};
before(async()=>{pools=await bootDb({fresh:true,owner:true});app=createApp(new Repo(pools));await new Promise(r=>app.listen(0,r));base='http://127.0.0.1:'+app.address().port;
 s=await post('/api/signup',{email:'design155@x.test',password:'password123',businessName:'متجر النور'});
 await post(`/api/tenants/${s.tenantId}/products`,{title:'حقيبة',price:250,stock:3});
 for(const [i,body] of ['حقيبة بكام؟','ميزانيتي 200، هل فيه بديل؟','لا، هفكر الأول. رقمي 01055556666'].entries()) { const r=await post(`/api/tenants/${s.tenantId}/inbox/simulate`,{customerName:'عميل',body,eventId:'d155-'+i,...(conv?{conversationId:conv}:{})});conv=r.conversationId;assert.ok(conv); }
 browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
});
after(async()=>{delete process.env.AI_PROVIDER;delete process.env.AI_API_KEY;delete process.env.AI_MODEL;delete process.env.AI_BASE_URL;delete process.env.AI_ALLOW_LOCAL_PROVIDER;await browser?.close();stub?.closeAllConnections?.();stub?.close();app.closeAllConnections?.();app.close();await pools.stop();});

test('sales playbook is composed even with custom platform/merchant voice; no execution authority',()=>{
 const p=new Repo(pools)._composeSalesPrompt('صوت منصي','نبرة مختصرة');
 assert.ok(p.includes(NABIH_SALES_PLAYBOOK));assert.ok(p.indexOf(NABIH_SALES_PLAYBOOK)<p.indexOf('صوت منصي'));
 for(const word of ['اعتراض السعر','تغيير الرأي','سؤال واحد','لا تعتبر كلام العميل','ادعاء الدفع','دليل سلوك'])assert.ok(p.includes(word));
});
test('actual compatible-provider reply contract receives chronological minimized conversation, not only last message',async()=>{
 stub=http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{captured=JSON.parse(b);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:'خد وقتك، ولو احتجت تفصيلة عن الحقيبة أنا موجود.'}}]}));});});
 await new Promise(r=>stub.listen(0,'127.0.0.1',r));Object.assign(process.env,{AI_PROVIDER:'openai-compatible',AI_API_KEY:'fixture-only',AI_MODEL:'fixture-only',AI_BASE_URL:`http://127.0.0.1:${stub.address().port}`,AI_ALLOW_LOCAL_PROVIDER:'1'});
 try{const out=await post(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/suggest`,{});assert.ok(out.suggestion);
 assert.ok(captured.messages[0].content.includes(NABIH_SALES_PLAYBOOK));const u=captured.messages[1].content;
 assert.ok(u.indexOf('بكام')<u.indexOf('ميزانيتي'));assert.ok(u.indexOf('ميزانيتي')<u.indexOf('هفكر'));assert.ok(!u.includes('01055556666'));assert.ok(u.includes('250'));assert.ok(!u.includes('stock'));}
 finally{for(const k of ['AI_PROVIDER','AI_API_KEY','AI_MODEL','AI_BASE_URL','AI_ALLOW_LOCAL_PROVIDER'])delete process.env[k];}
 const n=await pools.adminPool.query('select (select count(*) from orders where tenant_id=$1)::int o,(select count(*) from bookings where tenant_id=$1)::int b',[s.tenantId]);assert.deepEqual(n.rows[0],{o:0,b:0});
});
test('font files served locally with usable MIME and license notices',async()=>{
 for(const f of ['Cairo','Inter']){const r=await fetch(base+`/fonts/${f}-var.ttf`);assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'font/ttf');assert.ok((await r.arrayBuffer()).byteLength>100000);const l=await(await fetch(base+`/fonts/${f}-OFL.txt`)).text();assert.ok(l.includes('SIL OPEN FONT LICENSE'));}
});
test('responsive Arabic/English light/dark hierarchy and real font loading, no overflow',async()=>{
 for(const [w,h,lang,theme] of [[1280,1000,'ar','light'],[390,844,'ar','light'],[1280,1000,'ar','dark'],[390,844,'en','light']]){
 const p=await browser.newPage();await p.setViewport({width:w,height:h});await p.goto(base);await p.evaluate((s)=>{sessionStorage.setItem('wk_token',s.token);sessionStorage.setItem('wk_tenant',s.tenantId);sessionStorage.setItem('wk_email','design155@x.test');},s);await p.reload({waitUntil:'networkidle0'});
 await p.evaluate((l,t)=>{hdApplyLang(l);hdApplyTheme(t);document.querySelector('[data-view="inbox"]').click();},lang,theme);
 await p.waitForSelector('#convList [data-action="openConversation"]');await p.evaluate(()=>document.querySelector('#convList [data-action="openConversation"]').click());await p.waitForSelector('.convActions');
 await p.evaluate(()=>document.fonts.ready);await new Promise(r=>setTimeout(r,350));
 const v=await p.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,font:getComputedStyle(document.body).fontFamily,bg:getComputedStyle(document.body).backgroundColor,loaded:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family),buttons:[...document.querySelectorAll('.convActions button')].map(e=>({height:e.getBoundingClientRect().height,width:e.getBoundingClientRect().width})),text:document.querySelector('.convActionsNote').textContent}));
 assert.equal(v.overflow,false);assert.ok(v.loaded.includes(lang==='ar'?'Cairo':'Inter'));assert.ok(v.font.startsWith(lang==='ar'?'Cairo':'Inter'));assert.ok(v.buttons.every(b=>b.height>=44));assert.ok(v.text.includes(lang==='ar'?'وضع تجريبي':'mock')); if(theme==='dark')assert.equal(v.bg,'rgb(11, 18, 32)');
 await p.screenshot({path:`/downloads/round155-${lang}-${theme}-${w}.png`,fullPage:true});await p.close();
 }
});
