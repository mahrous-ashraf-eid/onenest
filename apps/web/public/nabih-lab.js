// Nabih lab: WhatsApp-style trial chat, "teach Nabih" corrections, prompt editor, unread marks,
// comment trial, and a plain help line per screen. Everything here is local/internal. Nothing is sent.
(function(){
'use strict';
const L=()=>hdRoot.lang==='en';
const T=(ar,en)=>L()?en:ar;
const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;};
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g,'ا').replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
const toks=s=>norm(s).split(' ').filter(w=>w.length>1);
const ICON={mic:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',cam:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',send:'<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 20l18-8L3 4v6l11 2-11 2z"/></svg>'};
const ic=(cls,svg)=>{const b=el('button',cls);b.innerHTML=svg;return b;};
const now=()=>new Date().toLocaleTimeString(L()?'en-GB':'ar-EG',{hour:'2-digit',minute:'2-digit',timeZone:'Africa/Cairo'});
const state={tenant:null,lessons:[],history:[],busy:false,epoch:0};
function matchLesson(text){const q=toks(text);if(q.length<1)return null;const nq=norm(text);let best=null,bs=0;
 for(const l of state.lessons){const lt=toks(l.question),nl=norm(l.question);if(!lt.length)continue;
  let sc=nq===nl?1:0;if(!sc){const inter=lt.filter(w=>q.includes(w)).length;sc=Math.min(inter/lt.length,inter/q.length);if(lt.length<2&&sc<1)sc=0;}
  if(sc>bs){bs=sc;best=l;}}
 return bs>=0.7?best:null;}
async function loadLessons(){const t=tenantId;const r=await api(`/api/tenants/${t}/nabih-lessons`);if(t!==tenantId)return;state.lessons=r.status===200?(r.data.lessons||[]):[];renderLessons();}
let host,thread,input,status,lessonBox,promptArea,promptMsg;
function bubble(kind,text,opts={}){const row=el('div','chatRow '+kind);const b=el('div','chatBubble');
 if(opts.tag){b.appendChild(el('small','chatTag',opts.tag));}
 if(opts.img){const im=document.createElement('img');im.src=opts.img;im.alt='';im.className='chatImg';b.appendChild(im);}
 if(text)b.appendChild(el('p','chatText',text));
 const meta=el('div','chatMeta');meta.appendChild(el('span','',now()));if(kind==='me'){const tk=el('span','tick','✓');meta.appendChild(tk);row._tick=tk;}
 b.appendChild(meta);row.appendChild(b);thread.appendChild(row);thread.scrollTop=thread.scrollHeight;return row;}
function teachForm(row,question,bubbleEl){if(row.querySelector('.teachForm'))return;
 const f=el('div','teachForm');f.appendChild(el('p','small',T('اكتب الإجابة الصح اللي عايز نبيه يقولها لما حد يسأل السؤال ده:','Write the right answer you want Nabih to give when someone asks this:')));
 const ta=document.createElement('textarea');ta.rows=3;ta.maxLength=1000;ta.placeholder=T('الإجابة الصح','The right answer');
 const save=el('button','',T('احفظ الدرس','Save lesson'));save.type='button';const cancel=el('button','ghost',T('إلغاء','Cancel'));cancel.type='button';const m=el('p','small mut');
 cancel.addEventListener('click',()=>f.remove());
 save.addEventListener('click',async()=>{const t=tenantId;const r=await api(`/api/tenants/${t}/nabih-lessons`,{method:'POST',body:JSON.stringify({question,answer:ta.value})});if(t!==tenantId)return;
  if(r.status===201){state.lessons.push({id:r.data.id,question:r.data.question,answer:r.data.answer});renderLessons();f.replaceChildren(el('p','small okTxt',T('نبيه اتعلّم. هيرد بإجابتك لو اتسأل نفس السؤال تقريبًا في التجربة. الدرس داخلي ومش بيتنشر.','Nabih learned it. He will use your answer for the same question in this trial. Internal only, never published.')));}
  else m.textContent=r.data.error||tr('errGeneric');});
 const row2=el('div','row wrap');row2.append(save,cancel);f.append(ta,row2,m);row.querySelector('.chatBubble').appendChild(f);ta.focus();}
function nabihBubble(question,text,tag,canTeach=true){const row=bubble('nabih',text,{tag});
 if(canTeach){const b=el('button','ghost teachBtn',T('مش عاجبني، علّمه','Not right? Teach him'));b.type='button';b.addEventListener('click',()=>teachForm(row,question));row.querySelector('.chatBubble').appendChild(b);}return row;}
async function send(text){text=(text||'').trim();if(!text||text.length>2000||state.busy)return;
 const ctx={auth:authGen,tenant:tenantId,epoch:state.epoch},ok=()=>ctx.auth===authGen&&ctx.tenant===tenantId&&ctx.epoch===state.epoch;
 state.busy=true;const me=bubble('me',text);
 try{
  const hit=matchLesson(text);
  if(hit){me._tick.textContent='✓✓';me._tick.classList.add('read');nabihBubble(text,hit.answer,T('من تعليمك','From your lesson'),false);state.history=[...state.history,{role:'customer',text},{role:'assistant',text:hit.answer}].slice(-10);return;}
  status.textContent=T('نبيه بيكتب…','Nabih is typing…');
  const r=await api(`/api/tenants/${ctx.tenant}/assistant-preview`,{method:'POST',body:JSON.stringify({message:text,history:state.history.slice(-10)})});
  if(!ok())return;status.textContent='';
  if(r.status!==200||typeof r.data.reply!=='string'){nabihBubble(text,r.data.error||tr('errGeneric'),T('خطأ','Error'),false);return;}
  me._tick.textContent='✓✓';me._tick.classList.add('read');
  state.history=[...state.history,{role:'customer',text},{role:'assistant',text:r.data.reply}].slice(-10);
  nabihBubble(text,r.data.reply,T('رد جاهز من إعداداتك (قالب ثابت، مش ذكاء اصطناعي)','Ready reply from your settings (fixed template, not AI)'));
 }finally{state.busy=false;}}
function renderLessons(){if(!lessonBox)return;lessonBox.replaceChildren();
 const sum=el('summary','',T(`اللي علّمته لنبيه (${state.lessons.length})`,`What you taught Nabih (${state.lessons.length})`));lessonBox.appendChild(sum);
 if(!state.lessons.length)lessonBox.appendChild(el('p','small mut',T('لسه مفيش دروس. لما رد نبيه مايعجبكش اضغط «مش عاجبني، علّمه».','No lessons yet. When a reply is wrong, press "Not right? Teach him".')));
 for(const l of state.lessons){const r=el('div','lessonRow');const t=el('div','');t.append(el('b','small',l.question),el('div','small',l.answer));const d=el('button','ghost qrDel','×');d.type='button';d.setAttribute('aria-label',T('احذف الدرس','Delete lesson'));
  d.addEventListener('click',async()=>{const tt=tenantId;const x=await api(`/api/tenants/${tt}/nabih-lessons/${l.id}`,{method:'DELETE'});if(tt!==tenantId)return;if(x.status===200){state.lessons=state.lessons.filter(z=>z.id!==l.id);renderLessons();}});
  r.append(t,d);lessonBox.appendChild(r);}}
async function loadPrompt(){const t=tenantId;const r=await api(`/api/tenants/${t}/prompts`);if(t!==tenantId||!promptArea)return;if(r.status===200){promptArea.value=r.data.merchantInstruction||'';promptArea.disabled=false;}else{promptArea.disabled=true;promptMsg.textContent=r.status===403?T('مالك المتجر بس هو اللي يعدّل التعليمات.','Only the store owner can edit the instructions.'):(r.data.error||tr('errGeneric'));}}
function build(){const ws=document.querySelector('#view-inbox .inboxWorkspace');if(!ws||ws.querySelector('.nabihLab'))return;
 host=el('aside','nabihLab card');host.setAttribute('aria-label',T('ورشة نبيه','Nabih workshop'));
 host.appendChild(el('h3','',T('ورشة نبيه: جرّبه وعلّمه','Nabih workshop: try him and teach him')));
 host.appendChild(el('p','helpLine',T('اكتب رسالة كأنك عميل وشوف نبيه هيرد بإيه. لو الرد مش عاجبك اضغط «علّمه» واكتب الإجابة الصح. اللي بتجربه هنا مش بيتبعت لأي حد.','Write a message as if you were a customer and see how Nabih replies. If the reply is wrong, press "Teach him" and write the right one. Nothing here is sent to anyone.')));
 thread=el('div','chatThread');thread.setAttribute('aria-live','polite');host.appendChild(thread);
 bubble('nabih',T('أهلًا! اسألني أي سؤال عن متجرك وأنا أرد عليك.','Hi! Ask me anything about your store.'),{tag:T('نبيه','Nabih')});
 const bar=el('div','chatBar');input=document.createElement('textarea');input.rows=1;input.maxLength=2000;input.placeholder=T('اكتب رسالة…','Type a message…');input.setAttribute('aria-label',T('رسالة تجريبية','Test message'));
 const mic=ic('ghost chatIcon',ICON.mic);mic.type='button';mic.setAttribute('aria-label',T('رسالة صوتية (تجريبي)','Voice message (demo)'));
 const pic=ic('ghost chatIcon',ICON.cam);pic.type='button';pic.setAttribute('aria-label',T('صورة (تجريبي)','Picture (demo)'));
 const file=document.createElement('input');file.type='file';file.accept='image/*';file.hidden=true;
 const go=ic('chatSend',ICON.send);go.type='button';go.setAttribute('aria-label',T('إرسال للتجربة','Send to the trial'));
 bar.append(pic,mic,input,go,file);host.appendChild(bar);status=el('p','small mut');status.setAttribute('role','status');host.appendChild(status);
 host.appendChild(el('p','small mut',T('زرّا الميكروفون والكاميرا تجريبيين: فهم الصوت وتحليل الصورة محتاجين خدمة ذكاء اصطناعي مدفوعة لسه مش متوصلة.','The microphone and camera buttons are demos: understanding voice and pictures needs a paid AI service that is not connected yet.')));
 go.addEventListener('click',()=>{const v=input.value;input.value='';send(v);});
 input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();go.click();}});
 mic.addEventListener('click',()=>{bubble('me',T('رسالة صوتية (تجريبي)','Voice message (demo)'));nabihBubble('',T('الصوت تجريبي لسه: مش بقدر أفهمه دلوقتي. اكتب رسالتك وهرد عليك.','Voice is a demo for now: I cannot understand it yet. Please type your message.'),T('تجريبي','Demo'),false);});
 pic.addEventListener('click',()=>file.click());
 file.addEventListener('change',()=>{const f=file.files[0];if(!f)return;const url=URL.createObjectURL(f);bubble('me','',{img:url});nabihBubble('',T('استلمت الصورة، لكن تحليل الصور تجريبي ومش شغال لسه. قولي في رسالة إيه اللي بتسأل عنه.','I got the picture, but picture analysis is a demo and not working yet. Please tell me in a message what you need.'),T('تجريبي','Demo'),false);file.value='';});
 lessonBox=el('details','lessonBox');host.appendChild(lessonBox);renderLessons();
 const pd=el('details','promptBox');pd.open=true;pd.appendChild(el('summary','',T('تعليمات نبيه والأسعار والمعلومات','Nabih instructions, prices and information')));
 pd.appendChild(el('p','helpLine',T('اكتب هنا طريقة كلام نبيه وأي معلومة تخص متجرك (مواعيد، سياسة الاستبدال، الشحن). بتتحفظ في قاعدة البيانات. الأسعار والإجماليات بتتاخد من المنتجات تلقائيًا ومش بتتغير بنص، فعدّل سعر المنتج من قسم المنتجات.','Write how Nabih should talk and any info about your store (hours, return policy, shipping). It is saved in the database. Prices and totals always come from your products and cannot be changed by text, so edit a price in Products.')));
 promptArea=document.createElement('textarea');promptArea.rows=5;promptArea.maxLength=2000;promptArea.placeholder=T('مثال: رد بلهجة ودودة ومختصرة، وقول إن الاستبدال خلال 14 يوم','Example: reply in a friendly short tone and mention the 14-day exchange policy');
 const sv=el('button','',T('احفظ التعليمات','Save instructions'));sv.type='button';promptMsg=el('p','small mut');promptMsg.setAttribute('role','status');
 sv.addEventListener('click',async()=>{const t=tenantId;sv.disabled=true;const r=await api(`/api/tenants/${t}/prompts`,{method:'PUT',body:JSON.stringify({merchantInstruction:promptArea.value})});sv.disabled=false;if(t!==tenantId)return;promptMsg.textContent=r.status===200?T('اتحفظت. جرّب نبيه فوق تاني عشان تشوف الفرق.','Saved. Try Nabih above again to see the difference.'):(r.status===403?T('مالك المتجر بس هو اللي يعدّل التعليمات.','Only the store owner can edit.'):(r.data.error||tr('errGeneric')));});
 const more=el('button','ghost',T('معلومات المنتجات والشحن والدفع','Products, shipping and payment info'));more.type='button';more.addEventListener('click',()=>showView('assistant'));
 const r2=el('div','row wrap');r2.append(sv,more);pd.append(promptArea,r2,promptMsg);host.appendChild(pd);
 ws.appendChild(host);state.tenant=tenantId;loadLessons();loadPrompt();if(dbReadsT!==tenantId)loadReads();}
// ---- unread marks
const readKey=()=>'onenest_read_'+tenantId;
let dbReads=null,dbReadsT=null;
const readMap=()=>{if(dbReads&&dbReadsT===tenantId)return dbReads;try{return JSON.parse(localStorage.getItem(readKey())||'{}')||{};}catch{return {};}};
async function loadReads(){const t=tenantId;try{const r=await api(`/api/tenants/${t}/inbox/reads`);if(t===tenantId&&r.status===200&&r.data&&r.data.reads){dbReads=r.data.reads;dbReadsT=t;decorate();}}catch{}}
let lockCid=null,lockTimer=null;
function lockBanner(txt){const th=document.querySelector('#view-inbox .threadHead,#view-inbox #thread,#view-inbox');if(!th)return;let b=document.getElementById('lockBanner');if(!txt){if(b)b.remove();return;}if(!b){b=el('div','lockBanner');b.id='lockBanner';b.setAttribute('role','status');th.insertBefore(b,th.firstChild);}b.textContent=txt;}
async function acquireLock(cid){const t=tenantId;if(lockCid&&lockCid!==cid){api(`/api/tenants/${t}/inbox/locks/${lockCid}`,{method:'DELETE'}).catch(()=>{});}
 lockCid=cid;clearInterval(lockTimer);
 const go=async()=>{if(lockCid!==cid||t!==tenantId)return;try{const r=await api(`/api/tenants/${t}/inbox/locks/${cid}`,{method:'PUT'});if(lockCid!==cid)return;if(r.status===409)lockBanner(T('🔒 ','')+T(`${(r.data&&r.data.heldBy)||'حد من الفريق'} بيرد على المحادثة دي دلوقتي. استنى أو كلّمه قبل ما ترد.`,`${(r.data&&r.data.heldBy)||'A teammate'} is replying to this chat right now. Wait or talk to them first.`));else lockBanner('');}catch{}};
 await go();lockTimer=setInterval(go,60000);}
function markRead(cid){try{acquireLock(cid);}catch{}const row=(typeof lastConvRows!=='undefined'?lastConvRows:[]).find(c=>c.id===cid);if(!row)return;const n=row.messageCount||0,m=readMap();m[cid]=n;if(dbReads&&dbReadsT===tenantId)dbReads[cid]=n;try{localStorage.setItem(readKey(),JSON.stringify(m));}catch{}const t=tenantId;api(`/api/tenants/${t}/inbox/reads`,{method:'PUT',body:JSON.stringify({conversationId:cid,count:n})}).catch(()=>{});decorate();}
let deco=false;
function decorate(){if(deco)return;deco=true;try{const list=$('convList');if(!list||typeof lastConvRows==='undefined')return;const m=readMap();let unread=0;
 list.querySelectorAll('.conversationCard').forEach(card=>{const row=lastConvRows[Number(card.dataset.idx)];if(!row)return;const isUnread=(row.messageCount||0)>(m[row.id]||0);card.classList.toggle('unreadConv',isUnread);card.classList.toggle('readConv',!isUnread);
  let b=card.querySelector('.readBadge');if(!b){b=el('small','readBadge');card.insertBefore(b,card.firstChild);}b.textContent=isUnread?T('● جديدة','● New'):T('✓ اتقرت','✓ Read');b.className='readBadge '+(isUnread?'isNew':'isRead');if(isUnread)unread++;});
 let c=document.querySelector('#view-inbox .unreadCount');const head=document.querySelector('#view-inbox .inboxHead');if(head){if(!c){c=el('span','unreadCount');head.insertBefore(c,head.firstChild);}c.textContent=unread?T(`${unread} جديدة`,`${unread} new`):T('مفيش جديد','All read');c.classList.toggle('has',!!unread);}
 }finally{deco=false;}}
// ---- comment trial
let cmVariant=0;
function buildComments(){const v=$('view-comments');if(!v||v.querySelector('.cmLab'))return;
 const card=el('div','card nabihLab cmLab');card.appendChild(el('h3','',T('جرّب نبيه على تعليق','Try Nabih on a comment')));
 card.appendChild(el('p','helpLine',T('اختار تعليق جاهز أو اكتب تعليقك، وشوف نبيه هيرد بإيه حسب القواعد اللي عندك تحت. لو الرد مش عاجبك اضغط «عدّل القاعدة». ده تجريبي ومش بينزل على فيسبوك ولا إنستجرام.','Pick a sample comment or write your own and see how Nabih replies using the rules below. If the reply is not right, press "Edit the rule". This is a demo and nothing is posted to Facebook or Instagram.')));
 const chips=el('div','row wrap');const th=el('div','chatThread cmThread');
 const push=(kind,text,tag)=>{const row=el('div','chatRow '+kind);const b=el('div','chatBubble');if(tag)b.appendChild(el('small','chatTag',tag));b.appendChild(el('p','chatText',text));const mt=el('div','chatMeta');mt.appendChild(el('span','',now()));b.appendChild(mt);row.appendChild(b);th.appendChild(row);th.scrollTop=th.scrollHeight;return b;};
 const run=async text=>{text=(text||'').trim();if(!text||text.length>2000)return;const t=tenantId;push('me',text,T('تعليق تجريبي','Sample comment'));
  const r=await api(`/api/tenants/${t}/comment-workflow/preview`,{method:'POST',body:JSON.stringify({body:text,commenterName:T('عميل تجريبي','Test customer'),channel:'simulated-facebook',isTopLevel:true,variant:cmVariant++,productId:'',postRef:null})});if(t!==tenantId)return;
  const p=r.status===200?r.data.preview:null;
  if(!p){push('nabih',r.data.error||tr('errGeneric'),T('خطأ','Error'));return;}
  if(p.matched){const b=push('nabih',p.publicReply,T(`رد علني، قاعدة «${p.ruleName}»`,`Public reply, rule "${p.ruleName}"`));if(p.privateMessage)b.appendChild(el('p','chatText small mut',T('رسالة خاصة: ','Private message: ')+p.privateMessage));
   const ed=el('button','ghost teachBtn',T('عدّل القاعدة','Edit the rule'));ed.type='button';ed.addEventListener('click',()=>{$('cmWorkflowPanel')?.scrollIntoView({behavior:'smooth',block:'start'});});b.appendChild(ed);}
  else{const why=p.reason==='paused'?T('القواعد متوقفة أو لسه ما اتعملتش. ضيف قاعدة (مثلًا قالب سؤال السعر) وفعّلها عشان نبيه يرد.','Rules are paused or not created yet. Add a rule (for example the price-question template) and switch it on so Nabih replies.'):T('مفيش قاعدة بتنطبق على التعليق ده، فنبيه مش هيرد.','No rule matches this comment, so Nabih will not reply.');
   const b=push('nabih',why,T('نبيه','Nabih'));const ad=el('button','ghost teachBtn',T('ضيف قاعدة','Add a rule'));ad.type='button';ad.addEventListener('click',()=>{document.querySelector('[data-action="newCommentRule"]')?.click();$('cmWorkflowPanel')?.scrollIntoView({behavior:'smooth',block:'start'});});b.appendChild(ad);}};
 for(const s of ['بكام ده؟','bkam el hoodie?','متاح مقاس L؟','شكرا ليكم']){const b=el('button','ghost qrChip',s);b.type='button';b.addEventListener('click',()=>run(s));chips.appendChild(b);}
 const bar=el('div','chatBar');const inp=document.createElement('input');inp.maxLength=2000;inp.placeholder=T('اكتب تعليق…','Type a comment…');inp.setAttribute('aria-label',T('تعليق تجريبي','Sample comment'));const go=ic('chatSend',ICON.send);go.type='button';go.setAttribute('aria-label',T('جرّب','Try'));
 go.addEventListener('click',()=>{const x=inp.value;inp.value='';run(x);});inp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();go.click();}});bar.append(inp,go);
 card.append(chips,th,bar);const hp=v.querySelector(':scope > .viewHelp');v.insertBefore(card,hp?hp.nextSibling:v.firstChild);}
// ---- help lines
const HELP={
 overview:['ده ملخص شغلك: المبيعات والأوردرات والرصيد. اضغط على أي كارت يفتح قسمه.','Your business at a glance: sales, orders and balance. Press any card to open it.'],
 inbox:['هنا رسايل العملاء. الجديد عليه علامة «جديدة». افتح محادثة عشان تقرأها، وجرّب نبيه في الورشة جنبها.','Customer messages are here. New ones are marked. Open one to read it, and try Nabih in the workshop beside it.'],
 orders:['هنا طلبات العملاء. افتح التفاصيل، راجع قايمة تأكيد الدفع عند الاستلام، وبعدين أكّد الأوردر.','Customer orders are here. Open the details, go through the cash-on-delivery checklist, then confirm.'],
 products:['ضيف منتجاتك هنا بالاسم والسعر والمخزون. السعر اللي هنا هو اللي نبيه بيستخدمه.','Add your products here with name, price and stock. Nabih uses the price you set here.'],
 comments:['هنا تعليقات الناس على منشوراتك وقواعد الرد عليها. جرّب تعليق فوق وشوف نبيه هيرد بإيه.','People\u2019s comments on your posts and the reply rules. Try a comment above and see how Nabih answers.'],
 assistant:['ده مكان معلومات نبيه: تعليماته وأقسام المنتجات والشحن والدفع. اللي تكتبه بيتحفظ.','Nabih\u2019s information lives here: his instructions and the products, shipping and payment sections. What you write is saved.'],
 customers:['قايمة عملائك وأوردراتهم.','Your customers and their orders.'],
 content:['اكتب منشورات وجهّز خطة الأسبوع. النشر الحقيقي مش متفعّل لسه.','Write posts and prepare a weekly plan. Real publishing is not switched on yet.'],
 ads:['جهّز حملاتك وإعلاناتك كمسودة. مفيش إعلان بينزل فعلًا.','Prepare campaigns and ads as drafts. Nothing is published.'],
 calendar:['تقويم منشوراتك المجدولة.','Your scheduled posts calendar.'],
 bookings:['المواعيد والحجوزات.','Appointments and bookings.'],
 automation:['ردود تلقائية على التعليقات بكلمات تحددها.','Automatic replies to comments using words you choose.'],
 settings:['الفريق وطرق الدفع وسياسة التأكيد. غيّر بحرص.','Team, payment methods and confirmation policy. Change with care.'],
 account:['رصيد النقاط وكلمة السر والخروج.','Points balance, password and logout.'],
 linking:['ربط حساباتك. الربط الحقيقي لسه غير متاح.','Connect your accounts. Real linking is not available yet.'],
 onboarding:['خطوات تجهيز متجرك.','Steps to set up your store.'],
 help:['شرح سريع لكل قسم.','A quick explanation of each section.']};
function addHelp(){for(const [k,[ar,en]] of Object.entries(HELP)){const v=document.getElementById('view-'+k);if(!v)continue;let p=v.querySelector(':scope > .viewHelp');if(!p){p=el('p','viewHelp');v.insertBefore(p,v.firstChild);}p.textContent=T(ar,en);}}
function refresh(){try{addHelp();if(document.querySelector('#view-inbox'))build();buildComments();decorate();}catch(e){console.error('nabih-lab',e&&e.message);}}
document.addEventListener('click',e=>{const c=e.target.closest&&e.target.closest('[data-action="openConversation"]');if(c){setTimeout(()=>{const row=lastConvRows[Number(c.dataset.idx)];if(row)markRead(row.id);},50);}});
let tick=null;const obs=new MutationObserver(()=>{if(tick)return;tick=setTimeout(()=>{tick=null;if(tenantId!==state.tenant&&host){host.remove();host=null;state.lessons=[];state.history=[];}refresh();},120);});
function start(){refresh();const cl=document.getElementById('convList');if(cl)obs.observe(cl,{childList:true});obs.observe(document.body,{attributes:true,subtree:true,attributeFilter:['class','lang']});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
