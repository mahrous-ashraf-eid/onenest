// Settings card: download a copy of the business data, or erase the account. Erase needs the password and a typed phrase.
(function(){
'use strict';
const L=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const T=(ar,en)=>L()?en:ar;
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
const PHRASE='احذف حسابي';
function build(card){
  card.replaceChildren();
  card.appendChild(el('h2','',T('بياناتك وحسابك','Your data and account')));
  card.appendChild(el('p','mut',T('نزّل نسخة من بيانات نشاطك. الأسرار ورموز الربط مش بتتضمن. السياسة الكاملة: ','Download a copy of your business data. Secrets and connector tokens are never included. Policy: ')));
  const a=el('a','',T('الخصوصية والشروط (مسودة)','Privacy and terms (draft)'));a.href='/legal.html';a.target='_blank';a.rel='noopener';card.lastChild.appendChild(a);
  const msg=el('p','mut','');
  const dl=el('button','ghost',T('تنزيل نسخة من بياناتي','Download my data'));
  dl.addEventListener('click',async()=>{
    msg.textContent='';const r=await api(`/api/tenants/${tenantId}/export`);
    if(r.status!==200){msg.textContent=(r.data&&r.data.error)||T('التنزيل للمالك فقط','Only the owner can download');return;}
    const u=URL.createObjectURL(new Blob([JSON.stringify(r.data,null,2)],{type:'application/json'}));
    const x=document.createElement('a');x.href=u;x.download='onenest-export.json';document.body.appendChild(x);x.click();x.remove();setTimeout(()=>URL.revokeObjectURL(u),2000);
  });
  card.appendChild(dl);
  card.appendChild(el('h3','',T('حذف الحساب','Delete account')));
  card.appendChild(el('p','mut',T('بيمسح حسابك والأنشطة اللي إنت المالك الوحيد ليها بكل بياناتها. مفيش رجوع. اكتب كلمة السر والعبارة: ','This erases your account and every business where you are the only owner, with all its data. It cannot be undone. Enter your password and the phrase: ')+PHRASE));
  const pw=el('input');pw.type='password';pw.autocomplete='current-password';pw.placeholder=T('كلمة السر','Password');
  const ph=el('input');ph.placeholder=PHRASE;
  const del=el('button','ghost',T('حذف حسابي نهائيًا','Delete my account permanently'));
  del.addEventListener('click',async()=>{
    msg.textContent='';
    const r=await api('/api/account/erase',{method:'POST',body:JSON.stringify({password:pw.value,confirm:ph.value.trim()})});
    if(r.status!==200){msg.textContent=(r.data&&r.data.error)||T('حصل خطأ','Something went wrong');return;}
    try{sessionStorage.clear();localStorage.clear();}catch(e){}
    location.reload();
  });
  card.append(pw,ph,del,msg);
}
function mount(){
  const v=document.getElementById('view-settings');if(!v)return;
  let c=document.getElementById('accountDataCard');
  if(!c){c=el('div','card');c.id='accountDataCard';v.appendChild(c);build(c);}
}
document.addEventListener('click',e=>{const n=e.target.closest&&e.target.closest('[data-view="settings"]');if(n)setTimeout(mount,80);});
})();
