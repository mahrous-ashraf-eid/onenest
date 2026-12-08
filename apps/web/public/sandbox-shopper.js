// Demo data only. Token is kept in memory, never embedded in a URL or persisted in storage.
'use strict';
const $=id=>document.getElementById(id);
const money=n=>(n/100).toLocaleString('ar-EG')+' ج.م';
let token,tenantId,current,busy=false;
async function request(path,body){
 const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
 const d=await r.json();if(!r.ok)throw new Error(d.error||'فشلت المحاولة');return d;
}
const call=(action,body={})=>request(`/api/tenants/${encodeURIComponent(tenantId)}/sandbox/shopper/${action}`,body);
async function run(fn){
 if(busy)return;
 busy=true;const main=document.querySelector('main');main.inert=true;main.setAttribute('aria-busy','true');
 try{$('notice').className='';$('notice').textContent='جارٍ تنفيذ المحاكاة المحلية…';await fn();}
 catch(e){$('notice').textContent=e.message;$('notice').className='error';}
 finally{busy=false;main.inert=false;main.removeAttribute('aria-busy');}
}
$('start').addEventListener('click',()=>run(async()=>{
 $('start').disabled=true;
 try{
  const s=await request('/api/signup',{email:crypto.randomUUID()+'@example.test',password:crypto.randomUUID(),businessName:'متجر المحاكاة فقط'});
  token=s.token;tenantId=s.tenantId;
  await call('catalog',{id:'demo-shirt',title:'تيشيرت قطني تجريبي',unitPriceMinor:35000,shippingMinor:7000,stock:5});
  $('qty').disabled=false;$('address').disabled=false;$('custName').disabled=false;$('custPhone').disabled=false;$('payMethod').disabled=false;$('quote').disabled=false;$('cleanup').disabled=false;$('erase').disabled=false;
  $('start').textContent='تجربة محلية جاهزة';$('notice').textContent='بدأت تجربة مستقلة ببيانات وهمية. لم يتم توصيل أي حساب حقيقي.';
 }catch(e){$('start').disabled=false;throw e;}
}));
$('quote').addEventListener('click',()=>run(async()=>{
 const q=await call('quote',{shopperId:'mock-shopper-A',requestKey:crypto.randomUUID(),productId:'demo-shirt',qty:Number($('qty').value),deliveryAddress:$('address').value,customerName:$('custName').value,customerPhone:$('custPhone').value,paymentMethod:$('payMethod').value});
 current=q;$('refreshStatus').disabled=false;$('summaryEmpty').hidden=true;$('summary').hidden=false;$('confirmed').hidden=true;
 $('summaryName').textContent=q.order.title+' × '+q.order.qty.toLocaleString('ar-EG');
 $('subtotal').textContent=money(q.order.unitPriceMinor*q.order.qty);$('shipping').textContent=money(q.order.shippingMinor);$('total').textContent=money(q.order.totalMinor);$('summaryAddress').textContent=q.order.deliveryAddress;
 $('consent').checked=false;$('confirm').disabled=true;$('step2').classList.add('active');
 $('notice').textContent='الملخص جاهز. المخزون لم يُخصم، ولم يُرسل أي إشعار.';
}));
$('consent').addEventListener('change',()=>{$('confirm').disabled=!$('consent').checked;});
$('confirm').addEventListener('click',()=>run(async()=>{
 if(!$('consent').checked||!current)return;
 $('confirm').disabled=true;
 try{
  await call('confirm',{shopperId:current.order.shopperId,orderId:current.order.id,confirmationToken:current.confirmationToken,summaryHash:current.order.consent.summaryHash,consentVersion:current.order.consent.version,expectedTotalMinor:current.order.totalMinor,confirm:true});
  $('summary').hidden=true;$('confirmed').hidden=false;$('step3').classList.add('active');
  $('notice').textContent='تم إنشاء طلب تجريبي واحد. الإشعارات محفوظة وتنتظر المعالجة المحلية.';
  await refresh();
 }catch(e){$('confirm').disabled=false;throw e;}
}));
async function refresh(){
 const s=await call('status',{orderId:current.order.id,shopperId:current.order.shopperId});
 $('stock').textContent=s.stockRemaining.toLocaleString('ar-EG');
 $('merchantState').textContent=s.order.status==='confirmed'?'طلب تجريبي مؤكد':'ينتظر تأكيد المحاكاة';
 $('merchantOrder').textContent=s.order.title+' × '+s.order.qty+' · '+money(s.order.totalMinor);
 const list=$('notifications');list.replaceChildren();
 for(const e of s.notifications){
  const li=document.createElement('li');
  const who=e.destination==='mock-merchant'?'إشعار التاجر':'إشعار المتسوق';
  const state={pending:'ينتظر المعالجة',processing:'قيد المعالجة المحلية',erased:'أُلغي بعد مسح البيانات',sent:'قُبل في صندوق المحاكاة المحلي',attention:'متعثر، يحتاج مراجعة'}[e.status];
  li.textContent=who+': '+state;
  if(e.status==='attention'){
   const retry=document.createElement('button');retry.className='secondary';retry.textContent='إعادة محاولة '+who;
   retry.addEventListener('click',()=>run(async()=>{
    retry.disabled=true;await call('retry',{notificationId:e.id});await refresh();
    $('notice').textContent='أُعيد الإشعار المتعثر لقائمة الانتظار. عالجه بزر المعالجة، دون إعادة الطلب أو خصم مخزون.';
   }));li.append(retry);
  }
  list.append(li);
 }
 $('dispatch').disabled=!s.notifications.some(e=>['pending','processing'].includes(e.status));
 return s;
}
$('dispatch').addEventListener('click',()=>run(async()=>{
 $('dispatch').disabled=true;await call('dispatch');const s=await refresh();
 $('notice').textContent=s.notifications.every(e=>e.status==='sent')
  ? 'قُبلت الإشعارات في صناديق المحاكاة فقط. لا رسالة واتساب ولا تنبيه خارجي.'
  : s.notifications.some(e=>e.status==='attention')
   ? 'الطلب مؤكد، لكن الإشعارات متعثرة. يمكنك إعادة المحاولة لكل إشعار، دون إنشاء الطلب من جديد.'
   : 'الطلب مؤكد. الإشعارات لم تُقبل بعد، وستتاح محاولة أخرى بعد ٣٠ ثانية.';
}));
$('erase').addEventListener('click',()=>run(async()=>{
 if(!window.confirm('مسح بيانات المتسوق التجريبي وتنقيح إشعاراته؟ لن يُلغى الطلب ولن يُعد المخزون.'))return;
 const out=await call('erase',{shopperId:'mock-shopper-A'});current=null;
 $('summary').hidden=true;$('summaryEmpty').hidden=false;$('confirmed').hidden=true;
 for(const id of ['summaryName','summaryAddress','subtotal','shipping','total','merchantOrder'])$(id).textContent='';
 $('notifications').replaceChildren();$('address').value='';$('consent').checked=false;$('confirm').disabled=true;$('dispatch').disabled=true;$('refreshStatus').disabled=true;
 $('merchantState').textContent='تم تنقيح بيانات المحاكاة';
 $('notice').textContent='تم تنقيح بيانات '+out.erased+' طلب تجريبي. هذا مسح بيانات، وليس إلغاء طلب أو إعادة مخزون.';
}));
$('cleanup').addEventListener('click',()=>run(async()=>{
 const out=await call('cleanup');$('notice').textContent='حُذف '+out.removed+' سجل محاكاة قديم مع نسخ إشعاراته. السجلات الحديثة محفوظة.';
}));
$('refreshStatus').addEventListener('click',()=>run(async()=>{
 if(!current)return;await refresh();$('notice').textContent='حُدثت الحالة من قاعدة المحاكاة. لم يُنشأ طلب جديد ولم يُخصم مخزون.';
}));
