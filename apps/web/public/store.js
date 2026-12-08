// OneNest storefront page. Public, read-only catalog + COD order request. No cookies, no tokens, no storage.
(function(){
'use strict';
const slug=location.pathname.split('/').pop();
const $=id=>document.getElementById(id);
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
let cur=null;
async function j(path,opts){const r=await fetch(path,opts);let d=null;try{d=await r.json();}catch{}return{status:r.status,data:d||{}};}
async function load(){
  const r=await j('/api/store/'+encodeURIComponent(slug));
  if(r.status!==200){$('sMsg').textContent=r.status===429?'محاولات كتير. جرّب بعد شوية.':'المتجر ده مش متاح دلوقتي.';return;}
  $('sTitle').textContent=r.data.title;document.title=r.data.title;
  const list=$('sList');list.replaceChildren();
  if(!r.data.products.length){$('sMsg').textContent='مفيش منتجات لسه.';return;}
  $('sMsg').hidden=true;
  for(const p of r.data.products){
    const c=el('div','sCard');c.appendChild(el('b','',p.title));c.appendChild(el('span','sPrice',p.price.toLocaleString('ar-EG')+' ج.م'));
    if(p.available){const b=el('button','sPrimary','اطلب');b.type='button';b.addEventListener('click',()=>open(p));c.appendChild(b);}else c.appendChild(el('span','sOut','خلصان دلوقتي'));
    list.appendChild(c);}
  const g=$('fGov');g.replaceChildren();const o0=el('option','','اختار المحافظة');o0.value='';g.appendChild(o0);
  for(const x of r.data.governorates){const o=el('option','',x);o.value=x;g.appendChild(o);}
}
function open(p){cur=p;$('sPName').textContent=p.title;$('fErr').textContent='';$('sDlg').showModal();}
$('fCancel').addEventListener('click',()=>$('sDlg').close());
$('fSend').addEventListener('click',async()=>{
  if(!cur)return;const b=$('fSend');
  const body={productId:cur.id,qty:Number($('fQty').value),customerName:$('fName').value,phone:$('fPhone').value,governorate:$('fGov').value,addressDetails:$('fAddr').value,website:$('fWeb').value};
  $('fErr').textContent='';b.disabled=true;
  const r=await j('/api/store/'+encodeURIComponent(slug)+'/orders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  b.disabled=false;
  if(r.status===200){$('sDlg').close();$('sMsg').hidden=false;$('sMsg').textContent=r.data.message||'وصلنا طلبك.';$('sForm').reset();window.scrollTo(0,0);}
  else $('fErr').textContent=(r.data&&r.data.error)||'حصلت مشكلة. جرّب تاني.';
});
load();
})();
