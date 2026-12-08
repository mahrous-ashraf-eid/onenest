// COD operations UI: return flow, courier/tracking, packing slip, product cost and the profit/cash report.
// Local only. Figures are estimates from recorded orders; no courier or payment integration.
(function(){
'use strict';
const L=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const T=(ar,en)=>L()?en:ar;
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
const REASONS=[['refused','رفض الاستلام','Refused at door'],['not_reachable','العميل مش بيرد','Not reachable'],['damaged','تالف','Damaged'],['changed_mind','غيّر رأيه','Changed mind'],['other','سبب آخر','Other']];
const RLABEL=k=>{const r=REASONS.find(x=>x[0]===k);return r?T(r[1],r[2]):'';};
const money=n=>`${Math.round(Number(n)*100)/100} ${T('ج','EGP')}`;
function panel(art,key){let p=art.querySelector('.codPanel');if(p){const same=p.dataset.k===key;p.remove();if(same)return null;}p=el('div','codPanel');p.dataset.k=key;p.style.cssText='margin:8px 0;padding:8px;border:1px solid var(--line,#ddd);border-radius:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center';art.appendChild(p);return p;}
function returnForm(art,o,reload){
  const p=panel(art,'ret');if(!p)return;
  const sel=el('select');for(const r of REASONS){const op=el('option','',T(r[1],r[2]));op.value=r[0];sel.appendChild(op);}
  const lab=el('label','');const cb=document.createElement('input');cb.type='checkbox';cb.checked=true;lab.append(cb,' '+T('رجّعه للمخزون','Put back in stock'));
  sel.addEventListener('change',()=>{cb.checked=sel.value!=='damaged';});
  const go=el('button','ghost',T('سجّل المرتجع','Record return'));const m=el('span','mut','');
  go.addEventListener('click',async()=>{
    if(!window.confirm(T('تسجيل الأوردر كمرتجع؟ مفيش رجوع في الحالة دي.','Record this order as returned? This cannot be undone.')))return;
    const r=await api(`/api/tenants/${tenantId}/orders/${o.id}/status`,{method:'POST',body:JSON.stringify({status:'returned',reason:sel.value,restock:cb.checked})});
    if(r.status!==200){m.textContent=(r.data&&r.data.error)||T('حصل خطأ','Error');return;}
    reload();
  });
  p.append(sel,lab,go,m);
}
function shipForm(art,o,reload){
  const p=panel(art,'ship');if(!p)return;
  const c=el('input');c.placeholder=T('شركة الشحن','Courier');c.value=o.carrier||'';c.maxLength=40;
  const t=el('input');t.placeholder=T('رقم التتبع','Tracking no.');t.value=o.trackingNo||'';t.maxLength=60;t.dir='ltr';
  const a=el('input');a.type='number';a.min=0;a.max=20;a.value=o.deliveryAttempts||0;a.title=T('محاولات التسليم','Delivery attempts');a.style.width='70px';
  const go=el('button','ghost',T('حفظ','Save'));const m=el('span','mut','');
  go.addEventListener('click',async()=>{
    const r=await api(`/api/tenants/${tenantId}/orders/${o.id}/shipping`,{method:'POST',body:JSON.stringify({carrier:c.value,trackingNo:t.value,attempts:Number(a.value)})});
    if(r.status!==200){m.textContent=(r.data&&r.data.error)||T('حصل خطأ','Error');return;}
    reload();
  });
  p.append(c,t,a,go,m);
}
function slip(o){
  const f=document.createElement('iframe');f.style.cssText='position:fixed;width:0;height:0;border:0';document.body.appendChild(f);
  const e=s=>String(s==null?'':s).replace(/[&<>"]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
  f.srcdoc=`<!doctype html><meta charset="utf-8"><body dir="rtl" style="font:16px sans-serif;padding:24px"><h2>${e(T('بوليصة تجهيز','Packing slip'))}</h2><p><b>${e(o.customerName)}</b><br><span dir="ltr">${e(o.phone)}</span></p><p>${e(o.governorate)} - ${e(o.addressDetails||'')}<br>${e(o.landmark||'')}</p><p>${e(o.productTitle||'')} x ${Number(o.qty)}</p><p><b>${e(T('المطلوب تحصيله','Cash to collect'))}: ${Number(o.total)} ${e(T('ج','EGP'))}</b></p><p dir="ltr">${e((o.carrier||'')+' '+(o.trackingNo||''))}</p><p style="color:#777;font-size:12px">${e(T('نسخة محلية للطباعة، مش بوليصة شركة شحن.','Local print copy, not a courier waybill.'))}</p>`;
  f.onload=()=>{f.contentWindow.focus();f.contentWindow.print();setTimeout(()=>f.remove(),4000);};
}
function decorate(){
  const list=document.getElementById('orderList');if(!list||typeof lastOrders==='undefined')return;
  for(const art of list.querySelectorAll('article.orderCompact:not([data-cod])')){
    art.dataset.cod='1';
    const b=art.querySelector('[data-idx]');if(!b)continue;const o=lastOrders[Number(b.dataset.idx)];if(!o)continue;
    const acts=art.querySelector('.orderActions');if(!acts)continue;
    const reload=()=>{loadOrders();if(typeof loadProducts==='function')loadProducts();if(typeof loadStockAlerts==='function')loadStockAlerts();setTimeout(report,400);};
    if(o.status==='returned'){const pill=art.querySelector('.orderStatus');if(pill)pill.textContent=T('مرتجع','Returned')+(o.returnReason?' · '+RLABEL(o.returnReason):'');}
    if(['confirmed','shipped','delivered'].includes(o.status)){
      const s=el('button','ghost',T('شحن','Courier'));s.addEventListener('click',()=>shipForm(art,o,reload));acts.appendChild(s);
      const pr=el('button','ghost',T('بوليصة','Slip'));pr.addEventListener('click',()=>slip(o));acts.appendChild(pr);
    }
    if(['shipped','delivered'].includes(o.status)){const r=el('button','ghost',T('مرتجع','Return'));r.addEventListener('click',()=>returnForm(art,o,reload));acts.appendChild(r);}
    if(o.carrier||o.trackingNo){const n=el('small','mut',`${o.carrier||''} ${o.trackingNo||''}${o.deliveryAttempts?' · '+T('محاولات: ','attempts: ')+o.deliveryAttempts:''}`);n.dir='ltr';art.querySelector('.orderCustomer')?.appendChild(n);}
  }
}
let card=null;
async function report(){
  if(!card)return;const days=Number(card.querySelector('select').value);const out=card.querySelector('.codOut');
  const r=await api(`/api/tenants/${tenantId}/cod-report?days=${days}`);
  if(r.status!==200){out.textContent=(r.data&&r.data.error)||T('للمالك فقط','Owner only');return;}
  const d=r.data;out.replaceChildren();
  const row=(k,v)=>{const p=el('p','');p.append(el('span','mut',k+': '),el('b','',v));out.appendChild(p);};
  row(T('صافي ربح تقديري','Estimated net profit'),money(d.estimatedNetProfit));
  row(T('إيراد المسلّم','Delivered revenue'),`${money(d.deliveredRevenue)} (${d.deliveredCount})`);
  row(T('تكلفة المسلّم','Delivered cost'),money(d.deliveredCost));
  row(T('المرتجع','Returns'),`${d.returnedCount} (${d.returnRate}%) · ${T('خسارة تالف','damaged loss')} ${money(d.returnedLossCost)}`);
  row(T('كاش عند شركات الشحن','Cash with couriers'),`${money(d.withCourierCash)} (${d.withCourierCount})`);
  for(const c of d.cashByCourier)row('  '+c.carrier,`${money(c.cash)} (${c.n})`);
  for(const x of d.returnReasons)row('  '+(RLABEL(x.reason)||x.reason),String(x.n));
  if(d.deliveredWithoutCost)out.appendChild(el('p','mut',T(`${d.deliveredWithoutCost} أوردر مسلّم منتجه من غير تكلفة، الربح مش دقيق لحد ما تدخلها.`,`${d.deliveredWithoutCost} delivered orders have no product cost; profit is not exact until you add it.`)));
  out.appendChild(el('p','mut',T('تقدير من الأوردرات المسجلة. مش شامل الإعلانات والمصاريف.','Estimate from recorded orders. Excludes ads and overhead.')));
}
async function costs(box){
  const r=await api(`/api/tenants/${tenantId}/products`);box.replaceChildren();if(r.status!==200)return;
  for(const p of (r.data.products||[]).filter(x=>x.kind!=='service').slice(0,50)){
    const row=el('div','');row.style.cssText='display:flex;gap:8px;align-items:center;margin:4px 0';
    const i=el('input');i.type='number';i.min=0;i.step='0.01';i.style.width='90px';i.value=p.cost==null?'':p.cost;i.placeholder=T('التكلفة','Cost');
    const s=el('button','ghost',T('حفظ','Save'));const m=el('small','mut','');
    s.addEventListener('click',async()=>{const v=i.value===''?null:Number(i.value);const x=await api(`/api/tenants/${tenantId}/products/${p.id}`,{method:'PATCH',body:JSON.stringify({cost:v})});m.textContent=x.status===200?T('اتحفظ','Saved'):((x.data&&x.data.error)||T('خطأ','Error'));if(x.status===200)report();});
    const n=el('bdi','',p.title);n.style.flex='1';row.append(n,i,s,m);box.appendChild(row);
  }
}
function mount(){
  const v=document.getElementById('view-orders');if(!v||document.getElementById('codCard'))return;
  card=el('div','card');card.id='codCard';
  card.appendChild(el('h2','',T('الكاش والربح (تقديري)','Cash and profit (estimate)')));
  const sel=el('select');for(const d of [7,30,90]){const o=el('option','',T(`آخر ${d} يوم`,`Last ${d} days`));o.value=d;if(d===30)o.selected=true;sel.appendChild(o);}
  sel.addEventListener('change',report);card.appendChild(sel);card.appendChild(el('div','codOut'));
  const det=document.createElement('details');det.appendChild(el('summary','',T('تكلفة المنتجات','Product costs')));const box=el('div','');det.appendChild(box);
  det.addEventListener('toggle',()=>{if(det.open)costs(box);});card.appendChild(det);
  v.appendChild(card);report();
}
document.addEventListener('click',e=>{if(e.target.closest&&e.target.closest('[data-view="orders"]'))setTimeout(()=>{mount();decorate();},120);});
const start=()=>{const l=document.getElementById('orderList');if(l)new MutationObserver(decorate).observe(l,{childList:true});mount();};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
