// Capture and scrub before reading storage, parsing or issuing any request.
let search=location.search;
history.replaceState(null,'',location.pathname);
const status=document.getElementById('callbackStatus');
const uncertain='تعذر التحقق من نتيجة المحاولة. لا تعِد إرسال رمز التفويض. لم تنجح قراءة الحالة تلقائيًا. يلزم فحص الحالة قبل بدء محاولة أخرى.';
function show(result){
 if(result.connectionEstablished!==false)throw Error();
 status.textContent=result.status==='denied'?'تم إلغاء التفويض. لم يتم ربط حساب.':result.status==='exchange-not-implemented'?'وصلت نتيجة التفويض وتم استهلاك المحاولة مرة واحدة. الربط الفعلي غير متاح بعد.':result.status==='quarantined'?'تم حفظ نتيجة الاختبار مشفرة في الحجر. لم يتم ربط حساب أو تفعيل إرسال.':uncertain;
}
async function complete(){
 let stateHash=null,token=null,root=null;
 const review=async result=>{if(result.status!=='quarantined'||!Number.isSafeInteger(result.attemptId))return;try{const response=await post('review',{attemptId:result.attemptId});if(!response.ok)return;const r=await response.json();if(r.state!=='offline-review-only'||r.readyForActivation!==false||r.connectionEstablished!==false||r.sendAuthorized!==false||!/^\d{1,32}$/.test(r.account?.professionalAccountId))return;const el=document.getElementById('candidateReview');el.replaceChildren();const title=document.createElement('h2');title.textContent='حساب مرشح غير متحقق';const account=document.createElement('p');account.textContent='معرّف الحساب المهني: '+r.account.professionalAccountId;const note=document.createElement('p');note.textContent='تمت مطابقة بيانات الاختبار فقط. صلاحية الرمز الفعلية غير معروفة. لم يتم تأكيد ملكية الحساب أو الاشتراك في الإشعارات أو تفعيل الإرسال.';el.append(title,account,note);el.hidden=false;}catch{/* Review failure never retries callback or changes custody result. */}};
 const post=(action,body)=>fetch(root+'/'+action,{method:'POST',credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  const flow=location.pathname.split('/').pop();
  if(!['facebook-business','instagram-login'].includes(flow))throw Error();
  token=sessionStorage.getItem('wk_token');const tenant=sessionStorage.getItem('wk_tenant');
  if(!token||!tenant){status.textContent='جلسة التاجر غير موجودة. ابدأ محاولة جديدة من نفس المتصفح بعد تسجيل الدخول.';return;}
  root='/api/tenants/'+encodeURIComponent(tenant)+'/connector-auth/'+flow;
  const states=new URLSearchParams(search).getAll('state');
  if(states.length===1&&/^[0-9a-f]{64}$/.test(states[0]))stateHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(states[0]))),b=>b.toString(16).padStart(2,'0')).join('');
  const response=await post('complete',{search});search='';
  const result=await response.json();if(!response.ok)throw Error();show(result);await review(result);
 }catch{
  search='';status.textContent=uncertain;
  // One metadata-only lookup, never resubmit callback/code, never poll.
  if(stateHash&&token&&root)try{const response=await post('recover',{stateHash});if(response.ok){const result=await response.json();show(result);await review(result);}}catch{/* Keep honest uncertainty. */}
 }finally{search='';stateHash=null;token=null;}
}
complete();
