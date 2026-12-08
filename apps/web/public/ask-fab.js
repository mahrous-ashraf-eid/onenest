// Floating assistant: keyword answers from live shop data (server side, read only). Not AI.
// Look matches the other apps: round brand button with a star, panel with a title bar, readable bubbles. Colors follow the app theme variables.
(function(){'use strict';
const L=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const T=(a,e)=>L()?e:a;
const NARROW=matchMedia('(max-width:820px)').matches;
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
const V=(n,f)=>`var(${n},${f})`;
const BRAND=V('--hd-green','#24483D'),INK=V('--hd-accent-ink','#fff'),CARD=V('--hd-panel',V('--card','#fff')),TXT=V('--hd-text',V('--text','#1b1b1b')),LINE=V('--hd-line','#d9cdba'),GOLD=V('--hd-accent','#B89A65'),SOFT=V('--hd-bg','#f5f1e8');
let fab=null,win=null;
function open(){
  if(win){win.remove();win=null;fab&&fab.setAttribute('aria-expanded','false');return;}
  win=el('div','');win.setAttribute('role','dialog');win.setAttribute('aria-label',T('المساعد','Assistant'));
  win.style.cssText=`position:fixed;inset-inline-end:14px;bottom:${NARROW?148:84}px;width:min(360px,calc(100vw - 28px));max-height:min(70vh,520px);background:${CARD};color:${TXT};border:1px solid ${LINE};border-radius:18px;display:flex;flex-direction:column;z-index:60;box-shadow:0 12px 36px rgba(0,0,0,.22);overflow:hidden;font-family:inherit`;
  const head=el('div','');head.style.cssText=`display:flex;align-items:center;gap:8px;padding:6px 12px;background:${BRAND};color:#fff;font-weight:700`;
  head.append(el('span','','✦'),el('span','',T('المساعد','Assistant')));
  const x=el('button','','×');x.setAttribute('aria-label',T('إغلاق','Close'));x.style.cssText='flex:none;width:32px;margin-inline-start:auto;background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;width:32px;height:32px;padding:0;margin-block:0';x.addEventListener('click',open);head.appendChild(x);
  const log=el('div','');log.setAttribute('aria-live','polite');log.style.cssText='overflow:auto;padding:10px 12px;flex:1';
  const add=(t,me)=>{const p=el('p','',t);p.style.cssText=`margin:6px 0;padding:8px 10px;border-radius:12px;font-size:14px;line-height:1.6;white-space:pre-wrap;max-width:88%;${me?`background:${BRAND};color:#fff;margin-inline-start:auto`:`background:${SOFT};color:${TXT};border:1px solid ${LINE}`}`;log.appendChild(p);log.scrollTop=log.scrollHeight;};
  add(T('أنا مساعد بسيط بيقرا بيانات متجرك الحية (مش ذكاء اصطناعي). اسأل عن الأوردرات أو المخزون أو الربح.','Simple helper that reads your live shop data (not AI). Ask about orders, stock or profit.'),false);
  const row=el('div','');row.style.cssText=`display:flex;gap:6px;padding:8px;border-top:1px solid ${LINE}`;
  const i=el('input');i.maxLength=300;i.style.cssText=`flex:1 1 auto;width:auto;min-width:0;margin:0;padding:9px 10px;border:1px solid ${LINE};border-radius:10px;background:${SOFT};color:${TXT};font:inherit`;i.placeholder=T('اكتب سؤالك','Your question');i.setAttribute('aria-label',T('سؤالك','Your question'));
  const b=el('button','',T('إرسال','Send'));b.style.cssText=`flex:none;width:auto;padding:0 14px;border:0;border-radius:10px;background:${BRAND};color:#fff;font:inherit;font-weight:700;cursor:pointer;min-height:38px`;
  let busy=false;
  const go=async(preset)=>{const q=(typeof preset==='string'?preset:i.value).trim();if(!q||busy)return;busy=true;i.value='';add(q,true);try{const r=await api(`/api/tenants/${tenantId}/ask`,{method:'POST',body:JSON.stringify({question:q})});add(r.status===200?r.data.answer:((r.data&&r.data.error)||T('حصل خطأ','Error')),false);}catch(e){add(T('حصل خطأ','Error'),false);}busy=false;};
  b.addEventListener('click',()=>go());i.addEventListener('keydown',e=>{if(e.key==='Enter')go();});
  const chips=el('div','');chips.style.cssText='display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px 0';const cur=(document.querySelector('.view:not(.hidden)')||{}).id||'';const SETS={'view-products':[['المخزون الناقص','Low stock'],['أوردرات النهاردة','Orders today']],'view-orders':[['أوردرات مستنية تأكيد','Orders waiting confirmation'],['مشحون عند الكوريير','With courier'],['مرتجع','Returns']],'view-inbox':[['أوردرات مستنية تأكيد','Orders waiting confirmation'],['أوردرات النهاردة','Orders today']]},DEF=[['أوردرات النهاردة','Orders today'],['أوردرات مستنية تأكيد','Orders waiting confirmation'],['المخزون الناقص','Low stock'],['الربح','Profit (owner)']];for(const[a,e2]of(SETS[cur]||DEF)){const c=el('button','',T(a,e2));c.type='button';c.dataset.fabChip=a;c.style.cssText=`width:auto;margin:0;padding:6px 12px;border-radius:999px;border:1px solid ${LINE};background:${SOFT};color:${TXT};font:inherit;font-size:13px;cursor:pointer`;c.addEventListener('click',()=>go(a));chips.append(c);}
  row.append(i,b);win.append(head,log,chips,row);document.body.appendChild(win);i.focus();fab&&fab.setAttribute('aria-expanded','true');
}
function sync(){
  const logged=typeof tenantId!=='undefined'&&tenantId&&!!document.getElementById('view-orders')&&!document.querySelector('#authView:not(.hidden)');
  if(logged&&!fab){fab=el('button','','✦');fab.setAttribute('aria-label',T('المساعد','Assistant'));fab.setAttribute('aria-expanded','false');fab.style.cssText=`position:fixed;inset-inline-end:14px;bottom:${NARROW?84:20}px;width:52px;height:52px;border-radius:50%;z-index:60;font-size:22px;border:2px solid ${GOLD};background:${BRAND};color:#fff;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.25);padding:0`;fab.addEventListener('click',open);document.body.appendChild(fab);}
  if(!logged&&fab){fab.remove();fab=null;if(win){win.remove();win=null;}}
}
setInterval(sync,1000);
})();
