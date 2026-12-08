import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const source=await readFile(new URL('../../web/public/trial-flow.js',import.meta.url),'utf8');
const ctx={};runInNewContext(source,ctx);const flow=ctx.OneNestTrial;

test('free-text catalog, price and shipping questions answered from fixtures in both languages',()=>{
 for(const lang of ['ar','en']){
  let s=flow.initial();
  s=flow.sendText(s,lang==='ar'?'عندكم ايه؟':'what do you have?',lang);
  const list=flow.view(s,lang).messages.at(-1).text;
  assert.match(list,lang==='ar'?/هودي شتوي/:/winter hoodie/);
  assert.match(list,lang==='ar'?/مش متاح دلوقتي/:/unavailable now/,'unavailable product marked');
  s=flow.sendText(s,lang==='ar'?'بكام الهودي؟':'hoodie price?',lang);
  assert.match(flow.view(s,lang).messages.at(-1).text,/500/);
  s=flow.sendText(s,lang==='ar'?'الشحن بكام؟':'shipping cost?',lang);
  assert.match(flow.view(s,lang).messages.at(-1).text,/70/);
  assert.doesNotMatch(flow.view(s,lang).messages.map(m=>m.text).join('\n'),/مخزون.*\d|stock.*\d/i,'never exposes stock counts');
 }
});

test('full order journey by free text: product, qty, gated consent, trial order recorded',async()=>{
 let s=flow.initial();
 // consent before any journey is inert-ish: it must not create an order
 s=flow.sendText(s,'أوافق','ar');
 assert.equal(flow.view(s,'ar').orders.length,0);
 s=flow.sendText(s,'عايز اطلب الهودي','ar');
 assert.equal(s.stage,'choose_qty');
 s=flow.sendText(s,'٢','ar');
 assert.equal(s.stage,'collect_details');s=flow.press(s,'#details-demo','ar');assert.equal(s.stage,'confirm');
 const summary=flow.view(s,'ar');
 assert.equal(summary.summary.total,2*500+70);
 assert.equal(summary.summary.simulated,true);
 assert.match(summary.messages.at(-1).text,/لا تنشئ طلبًا حقيقيًا/);
 s=flow.sendText(s,'أوافق على الملخص','ar');
 assert.equal(s.stage,'idle');
 const out=flow.view(s,'ar');
 assert.equal(out.orders.length,1);
 assert.equal(out.orders[0].id,'TRIAL-0001');
 assert.equal(out.orders[0].simulated,true);
 assert.match(out.messages.at(-1).text,/لا طلب حقيقي/);
 // chat bubbles stay shopper-plain: engineering/gating language lives in secondary help text, not chat
 assert.doesNotMatch(out.messages.at(-1).text,/بوابات|gates|merchant-defined|تفويض/);
 const help=await readFile(new URL('../../web/public/hd-landing.js',import.meta.url),'utf8');
 assert.match(help,/بوابات الطلب والدفع المستقلة/,'gating explanation kept as secondary help text');
});

test('chip journey mirrors text journey; unavailable product cannot be ordered',()=>{
 let s=flow.initial();
 s=flow.press(s,'#order:hoodie','ar');
 assert.equal(s.stage,'choose_qty');
 s=flow.press(s,'#qty:3','ar');
 assert.equal(s.stage,'collect_details');s=flow.press(s,'#details-demo','ar');assert.equal(s.stage,'confirm');
 assert.equal(flow.view(s,'ar').summary.total,3*500+70);
 s=flow.press(s,'#confirm','ar');
 assert.equal(flow.view(s,'ar').orders[0].id,'TRIAL-0001');
 // watch is unavailable: order chip answers with availability instead of starting a journey
 let s2=flow.press(flow.initial(),'#order:watch','en');
 assert.equal(s2.stage,'idle');
 assert.match(flow.view(s2,'en').messages.at(-1).text,/unavailable/);
 // early confirm press does nothing
 let s3=flow.press(flow.initial(),'#confirm','ar');
 assert.equal(flow.view(s3,'ar').messages.length,1,'only intro remains');
 // cancel mid-journey returns to idle
 let s4=flow.press(flow.initial(),'#order:bag','ar');
 s4=flow.press(s4,'#cancel','ar');
 assert.equal(s4.stage,'idle');
});

test('session quota burns per message and blocks further sends when exhausted',()=>{
 let s=flow.initial();
 assert.equal(flow.view(s,'ar').quota,flow.quota);
 s=flow.sendText(s,'السلام عليكم','ar');
 assert.equal(flow.view(s,'ar').quota,flow.quota-1);
 assert.match(flow.view(s,'ar').quotaText,/رسايل متبقية/);
 for(let i=0;i<flow.quota-1;i++) s=flow.sendText(s,'سؤال','ar');
 assert.equal(flow.view(s,'ar').quota,0);
 assert.match(flow.view(s,'ar').messages.at(-1).text,/خلصت رسايل/,'one honest exhaustion notice');
 const before=flow.view(s,'ar').messages.length;
 s=flow.sendText(s,'عندكم ايه؟','ar');
 assert.equal(flow.view(s,'ar').messages.length,before,'blocked sends add nothing');
 s=flow.press(s,'#catalog','ar');
 assert.equal(flow.view(s,'ar').messages.length,before,'blocked chip presses add nothing');
 // every chip route uses the common exhaustion notice when it burns the last message
 let q1={...flow.initial(),quota:1};
 q1=flow.press(q1,'#shipping','ar');
 assert.equal(flow.view(q1,'ar').quota,0);
 assert.match(flow.view(q1,'ar').messages.at(-1).text,/خلصت رسايل/,'chip route exhaustion notice');
 let q2={...flow.initial(),quota:1};
 q2=flow.press(q2,'#order:hoodie','ar');
 assert.match(flow.view(q2,'ar').messages.at(-1).text,/خلصت رسايل/,'order chip route exhaustion notice');
 let q3={...flow.initial(),quota:1};
 q3=flow.sendText(q3,'الشحن بكام؟','en');
 assert.match(flow.view(q3,'en').messages.at(-1).text,/out of messages/,'text route exhaustion notice');
 // reset restores quota and drops orders
 s=flow.press(s,'reset','ar');
 assert.equal(flow.view(s,'ar').quota,flow.quota);
 assert.equal(flow.view(s,'ar').orders.length,0);
});

test('fallback stays honest about fixed rules; intro labels simulation, not live AI',()=>{
 for(const lang of ['ar','en']){
  let s=flow.initial();
  assert.match(flow.view(s,lang).messages[0].text,lang==='ar'?/قواعد ثابتة/:/fixed rules/);
  assert.match(flow.view(s,lang).messages[0].text,lang==='ar'?/مش نموذج ذكاء اصطناعي حي/:/not a live AI model/);
  s=flow.sendText(s,'ما هو رأيك في السياسة؟',lang);
  assert.match(flow.view(s,lang).messages.at(-1).text,lang==='ar'?/بقواعد|المحاكاة دي بتفهم/:/simulation only understands/);
 }
});

test('trial module has no account, network, storage or dynamic-code capability',()=>{
 assert.doesNotMatch(source,/\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|eval)\s*[.(]/);
});

test('landing trial markup: tabs, real input form, quota line, signup link, honest labels',async()=>{
 const html=await readFile(new URL('../../web/public/landing.html',import.meta.url),'utf8');
 const js=await readFile(new URL('../../web/public/hd-landing.js',import.meta.url),'utf8');
 const block=html.slice(html.indexOf('id="trial"'),html.indexOf('id="features"'));
 assert.match(block,/role="tablist"/);
 assert.match(block,/id="trialPanelProducts"[^>]*hidden/);
 assert.match(block,/<form id="trialForm"/);
 assert.match(block,/id="trialInput"[^>]*maxlength="500"/);
 assert.match(block,/index.html\?tab=signup/);
 // no nonfunctional image/voice controls anywhere in the trial
 assert.doesNotMatch(block,/صورة|فويس|voice|image|microphone|camera/i);
 // labels: fixed rules, not live AI
 assert.match(block,/ليست ذكاءً اصطناعيًا حيًا/);
 for(const key of ['trialTabChat','trialTabProducts','trialTabOrders','trialPh','trialSend','trialProductsNote','trialOrdersNote','trialOrdersEmpty']){
  assert.ok(js.includes(key+':'),'missing i18n key '+key);
 }
 assert.match(html,/src="trial-flow.js"/);
});

test('entire landing: customer-facing copy, honest simulation labels, no developer status or live claims',async()=>{
 const js=await readFile(new URL('../../web/public/hd-landing.js',import.meta.url),'utf8');
 const html=await readFile(new URL('../../web/public/landing.html',import.meta.url),'utf8');
 // honest about simulation, AR + EN
 assert.match(js,/مش ذكاء اصطناعي حي متصل/);assert.match(js,/not a connected live AI/);
 assert.match(js,/'محاكاة'/);assert.match(js,/'simulation'/);
 // simulation-only capabilities are tagged in markup
 assert.equal((html.match(/class="hd-tag" data-i18n="f[16]tag"/g)||[]).length,2);
 // developer-facing project status copy removed by product decision (user 2026-11-23)
 assert.doesNotMatch(js,/in development|قيد التطوير|planned, not enabled|قدرة مخططة/);
 // no false live-availability claims
 assert.doesNotMatch(js,/متصل الآن بفيسبوك|connected to Facebook now|Three steps and you are live/);
 // 3 steps markup preserved
 assert.equal((html.match(/data-i18n="s[123]t"/g)||[]).length,3);
 assert.equal((html.match(/data-i18n="s[123]p"/g)||[]).length,3);
 // every markup i18n key exists in both dictionaries
 const keys=new Set([...html.matchAll(/data-i18n(?:-html|-ph|-aria)?="(\w+)"/g)].map(m=>m[1]));
 for(const k of keys){const n=(js.match(new RegExp("\\b"+k+":",'g'))||[]).length;assert.ok(n>=2,'key not in both dicts: '+k);}
});
