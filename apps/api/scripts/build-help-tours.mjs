// Silent screen tours of actual UI, not continuous task recordings. Synthetic local data only.
import puppeteer from 'puppeteer-core';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
if(process.env.NODE_ENV==='production')throw Error('Production mode is forbidden for tutorial generation');
if(process.env.DATABASE_URL)throw Error('External databases are forbidden for tutorial generation');
process.env.PG_PORT='5586';process.env.PG_DATA_DIR='/tmp/onenest-help175-pg';process.env.AI_PROVIDER='mock';
const{bootDb}=await import('../src/db.mjs');const{Repo}=await import('../src/repo.mjs');const{createApp}=await import('../src/server.mjs');
const pools=await bootDb({fresh:true,owner:true}),repo=new Repo(pools),app=createApp(repo,{rateLimitMax:10000});
await new Promise(r=>app.listen(0,'127.0.0.1',r));let browser;
const out=new URL('../../web/public/help/',import.meta.url).pathname,frames='/tmp/onenest-help175-frames';
await mkdir(out,{recursive:true});await mkdir(frames,{recursive:true});
try{
 browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox']});
 const p=await browser.newPage();await p.setViewport({width:1100,height:900});
 await p.goto('http://127.0.0.1:'+app.address().port+'/index.html?tab=signup',{waitUntil:'networkidle0'});
 const fill=async(id,value)=>p.$eval('#'+id,(e,v)=>{e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));},value);
 const act=async(action)=>p.evaluate(a=>document.querySelector('[data-action="'+a+'"]').click(),action);
 const nav=async(view,ready)=>{await p.evaluate(v=>showView(v),view);if(ready)await p.waitForFunction(ready);};
 await fill('suBiz','متجر شرح توضيحي');await fill('suEmail','help175@synthetic.test');await fill('suPass','synthetic-tutorial175');await act('doSignup');
 await p.waitForFunction(()=>!document.querySelector('#dashView').classList.contains('hidden')&&document.querySelector('#obSteps').children.length===7);
 await nav('products');await fill('pTitle','قميص توضيحي');await fill('pPrice','125');await fill('pStock','10');await act('addProduct');await p.waitForFunction(()=>document.querySelector('#prodList').textContent.includes('قميص توضيحي'));
 await p.select('#pKind','service');await fill('pTitle','جلسة توضيحية');await fill('pPrice','90');await fill('pDuration','30');await act('addProduct');await p.waitForFunction(()=>document.querySelector('#prodList').textContent.includes('جلسة توضيحية'));
 async function shot(id,n,caption,selector){
  await p.evaluate(({caption,selector})=>{document.querySelector('#tutorialCaption')?.remove();if(selector)document.querySelector(selector)?.scrollIntoView({block:document.querySelector(selector)?.matches('input,textarea,select')?'center':'start',behavior:'instant'});const e=document.createElement('div');e.id='tutorialCaption';e.textContent=caption;e.style.cssText='position:fixed;bottom:0;left:0;right:0;padding:20px;background:#f5ead8;color:#3d2b1d;text-align:center;font:700 22px Arial;z-index:99999';document.body.append(e);}, {caption,selector});
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await p.screenshot({path:frames+'/'+id+'-'+n+'.png'});
 }
 async function finish(id){const seq=frames+'/'+id+'.txt';await writeFile(seq,[0,1,2,3].map(n=>`file '${frames}/${id}-${n}.png'\nduration 5\n`).join('')+`file '${frames}/${id}-3.png'\n`);execFileSync('ffmpeg',['-y','-f','concat','-safe','0','-i',seq,'-vf','fps=12,format=yuv420p','-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','5','-b:v','220k',out+id+'-tour.webm'],{stdio:'pipe'});execFileSync('ffmpeg',['-y','-i',frames+'/'+id+'-0.png',out+id+'-tour-poster.png'],{stdio:'pipe'});}
 await nav('onboarding',()=>document.querySelector('#obSteps').children.length===7);await shot('setup',0,'١. راجع خطوات التهيئة السبع، إرشاد فقط لا يفعّل الربط','#view-onboarding');
 await nav('settings',()=>!document.querySelector('#piSave').disabled);await shot('setup',1,'٢. احفظ بيانات استقبال التحويل بعد التأكد منها','#piVodafone');
 await shot('setup',2,'٣. أضف حساب موظف مسجل واختر أقسامه فقط','#teamCard');
 await nav('bookings',()=>!document.querySelector('#bkTzCard').classList.contains('hidden'));await shot('setup',3,'٤. للخدمات: أكد المنطقة الزمنية قبل ضبط المتاح والحجز','#bkTzCard');await finish('setup');
 await nav('orders',()=>document.querySelector('#oProduct').options.length>0);await shot('orders',0,'١. نموذج أوردر يدوي، ليس موافقة مستقلة من العميل','#view-orders');
 await fill('oName','عميل توضيحي');await fill('oPhone','01012345678');await fill('oAddress','عنوان توضيحي محلي');await p.select('#oGov','القاهرة');await shot('orders',1,'٢. أكمل بيانات العميل والسلعة والمحافظة وطريقة الدفع','#oName');
 await act('makeSummary');await p.waitForSelector('#oSummary [data-action="confirmOrder"]');await shot('orders',2,'٣. راجع الملخص مع العميل قبل التأكيد، لا ننفذ التأكيد في هذه الجولة','#oSummary');
 await shot('orders',3,'٤. تأكيد الأوردر ليس إثبات دفع، التحويل يحتاج مراجعة حسابك','#oPayment');await finish('orders');
 await nav('linking');await shot('channels',0,'١. قناة محاكاة محلية تختلف عن ويبهوك الوارد','#view-linking');
 await fill('chName','قناة شرح محلية');await p.$eval('#chSim',e=>e.checked=true);await shot('channels',1,'٢. اختر المحاكاة المحلية للتجربة فقط، لا مفتاح ولا استقبال خارجي','#chName');await act('createChannel');await p.waitForFunction(()=>document.querySelector('#channelList').textContent.includes('قناة شرح محلية'));
 await shot('channels',2,'٣. راجع وسم القناة، ليست ربطًا بواتساب أو ميتا','#channelList');
 await nav('inbox');await shot('channels',3,'٤. الرسائل التجريبية من صندوق الوارد، لا إرسال خارجي','#view-inbox');await finish('channels');
 await nav('assistant',()=>!document.querySelector('#npSave').disabled);await shot('assistant',0,'١. تعليمات نبيه تخص متجرك، التشغيل الحالي قوالب تجريبية','#npCard');
 await fill('npMerchant','رد باختصار واطلب توضيح المنتج عند الالتباس');await shot('assistant',1,'٢. مثال تعليمة محلية، راجعها قبل الحفظ','#npMerchant');await act('saveNabihPrompt');await p.waitForFunction(()=>document.querySelector('#npMsg').classList.contains('ok'));
 await shot('assistant',2,'٣. الأسعار والتأكيد والدفع لا تتغير بتعليمات مكتوبة','#npBoundary');
 await nav('inbox');await shot('assistant',3,'٤. المسودات ليست إرسالًا، إغلاق البيع التجريبي له قناة وشروط مستقلة','#view-inbox');await finish('assistant');
 await nav('content',()=>!document.querySelector('#mpFields').disabled);await shot('content',0,'١. محاكي النشر محلي فقط، لا منصة خارجية متصلة','#mpCard');
 await shot('content',1,'٢. نافذة وسقف وتفويض للمحاكاة فقط، لا نفعّلها في الجولة','#mpStart');
 await shot('content',2,'٣. خطة أسبوعية تبدأ السبت، راجع تكلفة النقاط قبل التوليد','#planWeek');
 await nav('calendar');await shot('content',3,'٤. الجدولة الحالية محلية، اعتماد النص لا ينشره خارجيًا','#view-calendar');await finish('content');
 await nav('account',()=>document.querySelector('#usageStatement').textContent.trim().length>0);await shot('balance',0,'١. نقاط المتجر منفصلة عن أموال عملائك','#balance');
 await shot('balance',1,'٢. طلب الشحن يحتاج مراجعة المشغّل، ليس تحويلًا حقيقيًا هنا','#pack');
 await shot('balance',2,'٣. راجع حالات طلبات الشحن، لا ترسل أموالًا لهذه التجربة','#myTopups');
 await shot('balance',3,'٤. كشف الاستخدام يوضح الخصومات والدفعات من السجل المحلي','#usageStatement');await finish('balance');
 console.log('Generated six synthetic silent screen tours, four five-second slides each. No live effects.');
}finally{await browser?.close();app.closeAllConnections?.();await new Promise(r=>app.close(r));await pools.stop();if(process.env.KEEP_HELP_FRAMES!=='1')await rm(frames,{recursive:true,force:true});}
