// Tasks, calls and customer segments. Internal only: nothing here contacts a customer.
(function(){
'use strict';
const L=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const T=(ar,en)=>L()?en:ar;
const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!=null)e.textContent=txt;return e;};
const KIND={task:['مهمة','Task'],call:['مكالمة','Call'],followup:['متابعة','Follow-up']};
function mount(){
  if(document.getElementById('view-tasks'))return true;
  const nav=document.querySelector('.navItem[data-view="calendar"]'),host=document.getElementById('view-calendar');
  if(!nav||!host)return false;
  const b=el('button','navItem');b.dataset.action='showView';b.dataset.view='tasks';b.type='button';
  b.innerHTML='<svg class="tkIc" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/></svg>';b.appendChild(el('span','',T('المهام والمتابعة','Tasks & follow-ups')));
  nav.parentNode.insertBefore(b,nav);
  const v=el('section','view hidden');v.id='view-tasks';host.parentNode.insertBefore(v,host);
  b.addEventListener('click',()=>setTimeout(load,0));
  return true;
}
async function load(){
  const v=document.getElementById('view-tasks');if(!v||typeof tenantId==='undefined'||!tenantId)return;
  const t=tenantId;
  const [a,s]=await Promise.all([api(`/api/tenants/${t}/tasks?status=all`),api(`/api/tenants/${t}/segments`).catch(()=>({status:0}))]);
  if(t!==tenantId)return;
  v.replaceChildren();
  v.appendChild(el('p','viewHelp',T('هنا مهامك ومكالمات المتابعة وشرايح عملائك. كله داخلي: مفيش حاجة بتتبعت لأي عميل.','Your tasks, follow-up calls and customer groups. All internal: nothing is sent to any customer.')));
  const card=el('div','card');v.appendChild(card);card.appendChild(el('h2','',T('المهام والمتابعة','Tasks & follow-ups')));
  const f=el('div','tkForm');
  const kind=el('select');for(const k of Object.keys(KIND)){const o=el('option','',T(KIND[k][0],KIND[k][1]));o.value=k;kind.appendChild(o);}
  const title=el('input');title.placeholder=T('عنوان المهمة (مثلًا: كلّم أحمد عن الأوردر)','Title (e.g. call Ahmed about the order)');title.maxLength=200;
  const due=el('input');due.type='datetime-local';
  const urg=el('label');const ck=el('input');ck.type='checkbox';urg.append(ck,' ',T('عاجل','Urgent'));
  const add=el('button','',T('إضافة','Add'));
  add.addEventListener('click',async()=>{if(!title.value.trim())return;const body={kind:kind.value,title:title.value.trim(),urgent:ck.checked};if(due.value)body.dueAt=new Date(due.value).toISOString();
    const r=await api(`/api/tenants/${t}/tasks`,{method:'POST',body:JSON.stringify(body)});if(r.status===201)load();else alert((r.data&&r.data.message)||'خطأ');});
  f.append(kind,title,due,urg,add);card.appendChild(f);
  const scan=el('button','ghost',T('دوّر على عملاء متضايقين في المحادثات','Scan chats for upset customers'));
  scan.addEventListener('click',async()=>{const rows=(typeof lastConvRows!=='undefined'?lastConvRows:[]).slice(0,30);let n=0;for(const c of rows){const r=await api(`/api/tenants/${t}/tasks/${c.id}/flag-upset`,{method:'POST',body:'{}'});if(r.data&&r.data.created)n++;}
    note.textContent=n?T(`اتضافت ${n} مهمة عاجلة. القاعدة بتدوّر على كلمات زي «اتأخر» و«زهقت»، مش ذكاء اصطناعي.`,`${n} urgent task(s) added. A simple keyword rule, not AI.`):T('مفيش عملاء متضايقين في المحادثات الحالية.','No upset customers in current chats.');note.hidden=false;if(n)load();});
  card.appendChild(scan);const note=el('div','tkNote');note.hidden=true;card.appendChild(note);
  const list=a.status===200?(a.data.tasks||[]):[];
  if(!list.length)card.appendChild(el('p','mut',T('مفيش مهام لسه.','No tasks yet.')));
  for(const k of list){
    const row=el('div','tkRow'+(k.urgent&&k.status==='open'?' urgent':'')+(k.status==='done'?' done':''));
    const cb=el('input');cb.type='checkbox';cb.checked=k.status==='done';cb.setAttribute('aria-label',T('تم','Done'));
    cb.addEventListener('change',async()=>{let outcome;if(cb.checked&&k.kind==='call'){outcome=prompt(T('نتيجة المكالمة (اختياري)','Call outcome (optional)'))||undefined;}
      await api(`/api/tenants/${t}/tasks/${k.id}`,{method:'PATCH',body:JSON.stringify({status:cb.checked?'done':'open',...(outcome?{outcome}:{})})});load();});
    const body=el('div','tkBody');const tt=el('div','tkTitle');tt.append(el('span','tkKind',T(KIND[k.kind][0],KIND[k.kind][1])),k.urgent?T('عاجل · ','Urgent · '):'',k.title);body.appendChild(tt);
    const meta=[];if(k.dueAt)meta.push(new Date(k.dueAt).toLocaleString(L()?'en-GB':'ar-EG',{timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short'}));if(k.note)meta.push(k.note);if(k.outcome)meta.push(T('النتيجة: ','Outcome: ')+k.outcome);
    if(meta.length)body.appendChild(el('div','tkMeta',meta.join(' · ')));
    const del=el('button','ghost','✕');del.setAttribute('aria-label',T('حذف','Delete'));del.addEventListener('click',async()=>{await api(`/api/tenants/${t}/tasks/${k.id}`,{method:'DELETE'});load();});
    row.append(cb,body,del);card.appendChild(row);}
  const sc=el('div','card');v.appendChild(sc);sc.appendChild(el('h2','',T('شرايح العملاء','Customer segments')));
  sc.appendChild(el('p','mut',T('محسوبة من الأوردرات المسجلة فعلًا. ده تجهيز بس: مفيش حملات بتتبعت.','Computed from recorded orders. Preparation only: no campaigns are sent.')));
  if(s.status===200){const g=el('div','tkSeg');for(const x of s.data.segments){const c=el('div','tkSegCard');c.appendChild(el('b','',String(x.count)));c.appendChild(el('span','',x.label));if(x.sample.length)c.appendChild(el('small','',x.sample.slice(0,3).map(m=>m.name||m.phone).join('، ')));g.appendChild(c);}sc.appendChild(g);}
  else sc.appendChild(el('p','mut',T('الشرايح محتاجة صلاحية الأوردرات.','Segments need the Orders permission.')));
}
function init(){if(!mount())return;}
new MutationObserver(()=>{try{init();}catch{}}).observe(document.body,{childList:true,subtree:true});
if(document.readyState!=='loading')init();else document.addEventListener('DOMContentLoaded',init);
})();
