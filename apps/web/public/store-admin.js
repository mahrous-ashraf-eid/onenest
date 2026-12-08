// Owner card: switch the OneNest storefront on/off, set the link name, manage blocked phones. Default off.
(function(){
'use strict';
const L=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const T=(ar,en)=>L()?en:ar;
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
let busy=false;
async function render(card){
  if(busy||typeof tenantId==='undefined'||!tenantId)return;busy=true;const t=tenantId;
  try{
    const r=await api(`/api/tenants/${t}/store`);if(t!==tenantId)return;
    card.replaceChildren();card.appendChild(el('h2','',T('متجرك على OneNest','Your OneNest store')));
    if(r.status!==200){card.appendChild(el('p','mut',T('إعدادات المتجر للمالك أو لمن عنده صلاحية الإعدادات.','Store settings need the owner or the Settings permission.')));return;}
    card.appendChild(el('p','mut',T('صفحة متجر للعملاء بنفس منتجاتك. مقفولة افتراضيًا. الطلبات بتوصل كمسودات والمخزون مبيقلّش غير لما تأكد. دي نسخة محلية للتجربة، مفيش نشر على النت.','A customer store page with your products. Off by default. Orders arrive as drafts and stock only drops when you confirm. Local trial: nothing is published online.')));
    const st=r.data.store||{slug:'',enabled:false,title:''};
    const slug=el('input');slug.value=st.slug;slug.placeholder='my-shop';slug.maxLength=30;slug.setAttribute('aria-label',T('اسم الرابط','Link name'));
    const title=el('input');title.value=st.title||'';title.placeholder=T('اسم المتجر (اختياري)','Store name (optional)');title.maxLength=80;
    const ck=el('input');ck.type='checkbox';ck.checked=!!st.enabled;const lab=el('label','',null);lab.append(ck,' ',T('المتجر شغال','Store is on'));
    const msg=el('p','mut','');
    const save=el('button','',T('حفظ','Save'));
    save.addEventListener('click',async()=>{const x=await api(`/api/tenants/${t}/store`,{method:'PUT',body:JSON.stringify({slug:slug.value.trim(),enabled:ck.checked,title:title.value})});msg.textContent=x.status===200?T('اتحفظ.','Saved.'):((x.data&&x.data.error)||'خطأ');if(x.status===200){busy=false;render(card);}});
    card.append(slug,title,lab,save,msg);
    if(st.slug){const a=el('a','',location.origin+st.path);a.href=st.path;a.target='_blank';a.rel='noopener';card.appendChild(el('p','mut',T('رابط المتجر: ','Store link: ')));card.lastChild.appendChild(a);}
    card.appendChild(el('h3','',T('أرقام محظورة (طلبات وهمية)','Blocked phones (fake orders)')));
    const bl=el('div','row wrap');const ph=el('input');ph.placeholder='01xxxxxxxxx';ph.inputMode='tel';const add=el('button','ghost',T('حظر','Block'));
    add.addEventListener('click',async()=>{if(!ph.value.trim())return;const x=await api(`/api/tenants/${t}/store/blocked`,{method:'POST',body:JSON.stringify({phone:ph.value.trim()})});if(x.status===200){busy=false;render(card);}else msg.textContent=(x.data&&x.data.error)||'خطأ';});
    bl.append(ph,add);card.appendChild(bl);
    for(const p of r.data.blocked||[]){const row=el('div','row');row.appendChild(el('span','',p));const d=el('button','ghost',T('إلغاء الحظر','Unblock'));d.addEventListener('click',async()=>{await api(`/api/tenants/${t}/store/blocked/${p}`,{method:'DELETE'});busy=false;render(card);});row.appendChild(d);card.appendChild(row);}
  }finally{busy=false;}
}
function mount(){
  const v=document.getElementById('view-settings');if(!v)return;
  let c=document.getElementById('storeAdminCard');
  if(!c){c=el('div','card');c.id='storeAdminCard';v.appendChild(c);}
  return c;
}
document.addEventListener('click',e=>{const n=e.target.closest&&e.target.closest('[data-view="settings"]');if(n)setTimeout(()=>{const c=mount();if(c)render(c);},50);});
})();
