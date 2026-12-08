import{fixtureDatabaseDir}from'./fixture-database.mjs';
// Round 62: drawer behavior verified in a real browser, not static CSS.
// Closed drawer must be genuinely hidden (offscreen, untabbable, invisible to AT);
// open drawer stays fully readable above the scrim with a visible close control;
// Escape closes and restores focus; both RTL and LTR narrow screens, 390 and 430px.
import {test} from 'node:test';import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
process.env.PG_PORT='5553';process.env.PG_DATA_DIR=fixtureDatabaseDir();process.env.AI_PROVIDER='mock';
const {bootDb}=await import('../src/db.mjs');const {Repo}=await import('../src/repo.mjs');const {createApp}=await import('../src/server.mjs');

test('mobile drawer hides genuinely when closed, works above the scrim when open, RTL and LTR',async()=>{
 const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools),server=createApp(repo,{rateLimitMax:10000});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 try{
  for(const dir of ['rtl','ltr']){
   for(const width of [390,430]){
    const p=await b.newPage();await p.setViewport({width,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
    await p.goto(base+'/'+(dir==='ltr'?'?lang=en':''),{waitUntil:'networkidle0'});
    assert.equal(await p.$eval('html',e=>e.dir),dir,'document direction');
    await p.tap('#tabSignup');await p.type('#suBiz','x');await p.type('#suEmail',`d-${dir}-${width}@x.test`);await p.type('#suPass','password123');await p.tap('[data-action="doSignup"]');
    await p.waitForFunction(()=>!document.getElementById('dashView').classList.contains('hidden'));await wait(500);

    // closed: hidden from layout reach, pointer, tab order and accessibility tree
    const closed=await p.evaluate(()=>{
     const w=document.getElementById('navWrap');const r=w.getBoundingClientRect();const cs=getComputedStyle(w);
     return {left:r.left,right:r.right,visibility:cs.visibility,vw:innerWidth,
       focusable:!!w.querySelector('.navItem').closest('[hidden], [inert]') || cs.visibility==='hidden'};
    });
    assert.equal(closed.visibility,'hidden',`${dir} ${width}: closed drawer visibility`);
    if(dir==='rtl')assert.ok(closed.left>=closed.vw,`${dir} ${width}: closed drawer fully off right edge, no sliver (left=${closed.left})`);
    else assert.ok(closed.right<=0,`${dir} ${width}: closed drawer fully off left edge, no sliver (right=${closed.right})`);
    assert.equal(await p.$eval('#navBurger',e=>e.getAttribute('aria-expanded')),'false');

    // tabbing must never land inside the closed drawer
    for(let i=0;i<25;i++)await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(()=>!!document.activeElement?.closest('#navWrap')),false,`${dir} ${width}: tab never enters closed drawer`);

    // open: drawer above scrim and fully interactive/readable, focus moved to close control
    await p.tap('#navBurger');await wait(450);
    assert.equal(await p.$eval('#navBurger',e=>e.getAttribute('aria-expanded')),'true');
    assert.equal(await p.evaluate(()=>document.activeElement?.id),'drawerClose',`${dir} ${width}: focus into drawer`);
    const open=await p.evaluate(()=>{
     const w=document.getElementById('navWrap');const r=w.getBoundingClientRect();
     const probe=document.elementFromPoint(r.left+r.width/2, r.top+120);
     const navItem=w.querySelector('.navItem.on')||w.querySelector('.navItem');
     const ir=navItem.getBoundingClientRect();
     const onItem=document.elementFromPoint(ir.left+ir.width/2, ir.top+ir.height/2);
     return {visibility:getComputedStyle(w).visibility,covered:!!probe?.closest('#navWrap'),itemHit:!!onItem?.closest('.navItem'),
       scrim:getComputedStyle(document.getElementById('drawerScrim')).display};
    });
    assert.equal(open.visibility,'visible');
    assert.equal(open.scrim,'block',`${dir} ${width}: scrim shows`);
    assert.ok(open.covered,`${dir} ${width}: drawer paints above scrim`);
    assert.ok(open.itemHit,`${dir} ${width}: nav items clickable, not dimmed by scrim`);
    // close control is actually clickable at its position
    const cr=await p.evaluate(()=>{const r=document.getElementById('drawerClose').getBoundingClientRect();const el=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return el?.id;});
    assert.equal(cr,'drawerClose',`${dir} ${width}: close control on top and clickable`);

    // Escape closes and restores focus to the burger
    await p.keyboard.press('Escape');await wait(450);
    assert.equal(await p.evaluate(()=>document.body.classList.contains('drawerOpen')),false,`${dir} ${width}: Escape closes`);
    assert.equal(await p.evaluate(()=>document.activeElement?.id),'navBurger',`${dir} ${width}: focus restored`);
    assert.equal(await p.evaluate(()=>getComputedStyle(document.getElementById('navWrap')).visibility),'hidden');

    // reopen then close via the internal ✕ button
    await p.tap('#navBurger');await wait(450);
    await p.tap('#drawerClose');await wait(450);
    assert.equal(await p.evaluate(()=>document.body.classList.contains('drawerOpen')),false,`${dir} ${width}: ✕ closes`);

    // reopen then close by picking a destination
    await p.tap('#navBurger');await wait(450);
    await p.evaluate(()=>document.querySelector('.navItem[data-view="orders"]').click());await wait(400);
    assert.equal(await p.evaluate(()=>document.body.classList.contains('drawerOpen')),false,`${dir} ${width}: destination closes`);
    // destination closure is a proper close: aria-expanded false and focus moved out of the hidden nav
    const destState=await p.evaluate(()=>{const b=document.getElementById('navBurger');const w=document.getElementById('navWrap');
     const ae=document.activeElement;
     return {aria:b.getAttribute('aria-expanded'),focusInNav:!!(ae&&w.contains(ae)),focusTag:ae?ae.tagName:null,
      focusInView:!!(ae&&ae.closest('#view-orders'))};});
    assert.equal(destState.aria,'false',`${dir} ${width}: destination closure resets aria-expanded`);
    assert.equal(destState.focusInNav,false,`${dir} ${width}: focus not trapped in hidden nav after destination pick`);
    assert.equal(destState.focusInView,true,`${dir} ${width}: focus moves into the selected view`);
    await p.close();
   }
  }
 }finally{await b.close();server.closeAllConnections?.();await new Promise(r=>server.close(r));await pools.stop();}
});
