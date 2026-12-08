// وحدة تحكم المشغّل — بلا معالجات inline: data-action + مستمع مفوّض.
let token = sessionStorage.getItem('wk_admin_token') || '';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
// جيل الهوية (مراجعة 142): نفس آلية التاجر المركزية — عدّاد رتيب يزيد عند كل
// انتقال هوية (دخول/خروج/تغيير كلمة سر/رفض دور)، وأي استجابة بدأت قبل الزيادة
// تُرمى StaleResponseError قبل أي كتابة DOM، فيغلق إعادة ملء قوائم المنصة بعد
// خروج المشغّل أو دخول حساب آخر/دور آخر على نفس الجهاز.
let authGen = 0,tenantDetailGeneration=0;
class StaleResponseError extends Error { constructor() { super('stale-auth-generation'); this.stale = true; } }
const api = async (path, opts = {}) => {
  const gen = authGen;
  const out = await apiRaw(path, opts);
  if (gen !== authGen) throw new StaleResponseError();
  return out;
};
if (typeof window !== 'undefined')
  window.addEventListener('unhandledrejection', (e) => {
    if (e.reason && e.reason.stale === true) e.preventDefault();
  });
const apiRaw = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
// مسح كل ما يخص الجلسة السابقة من DOM والكاشات عند أي انتقال هوية.
function clearSensitiveState() {
  tenantDetailGeneration++;window._tenants = []; window._topups = [];
  for (const id of ['tenantsList', 'tenantDetail', 'pendingList']) { const el = $(id); if (el) el.innerHTML = ''; }
  const pp = $('platPrompt'); if (pp) pp.value = '';
  const pb = $('platBoundary'); if (pb) pb.textContent = '';
  const ps = $('platPromptState'); if (ps) ps.textContent = '';
  const who = $('who'); if (who) who.textContent = '';
}
const msg = (id, text, ok) => { const el = $(id); el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); };

async function enter() {
  const me = await api('/api/me');
  if (me.status === 200 && me.data.mustChangePassword) { showChange(); return; }
  if (me.status !== 200 || !me.data.isPlatformAdmin) {
    msg('loginMsg', 'هذا الحساب ليس حساب مشغّل منصة', false);
    authGen++; clearSensitiveState();
    token = ''; sessionStorage.removeItem('wk_admin_token');
    $('loginView').classList.remove('hidden'); $('consoleView').classList.add('hidden');
    return;
  }
  const st = await api('/api/mfa/status', { method: 'POST', body: '{}' });
  if (st.status === 200 && st.data.enabled && !st.data.verified) return showMfa(false);
  if (st.status === 200 && !st.data.enabled && me.data.mfaRequired) return showMfa(true);
  $('who').textContent = me.data.email;
  loadPlatformPrompt();
  $('loginView').classList.add('hidden'); $('consoleView').classList.remove('hidden');
  loadPending();
  loadTenants();
}

// ملخص المتاجر التشغيلي (135): أرصدة وطوابير فقط — بلا محتوى تجاري
async function loadTenants() {
  tenantDetailGeneration++;
  const { data } = await api('/api/platform/tenants');
  window._tenants = (data.tenants || []).map((t) => t.id);
  $('tenantsList').innerHTML = (data.tenants || []).map((t, ti) =>
    `<div class="card">
       <div class="row"><b>${esc(t.businessName)}</b><span class="mut" dir="ltr">${esc(t.id)}</span></div>
       <p class="mut">الرصيد: ${Number(t.balance)} نقطة — الأعضاء: ${t.memberCount} — شحنات معلقة: ${t.pendingTopups} — تعارضات حجز مفتوحة: ${t.openBookingHolds} — أدلة إيصالات محجوزة: ${t.heldReceiptEvidence}</p>
       <p class="mut">أنشئ ${esc(new Date(t.createdAt).toLocaleString('ar-EG'))}</p>
       <div class="row"><button class="ghost" data-action="tenantDetail" data-idx="${ti}">تفصيل الدفاتر</button></div>
     </div>`
  ).join('') || '<p class="mut">لا متاجر بعد</p>';
  $('tenantDetail').innerHTML = '';
}

async function tenantDetail(tenantId) {
  const generation=++tenantDetailGeneration;$('tenantDetail').textContent='جاري تحميل المتجر المحدد…';
  const { status, data } = await api(`/api/platform/tenants/${tenantId}`);
  if(generation!==tenantDetailGeneration)return;
  if (status !== 200) return msg('msg', data.error || 'حصل خطأ', false);
  const d = data.detail;if(!d||d.tenant.id!==tenantId)return;
  const investigationResult=await api(`/api/platform/tenants/${encodeURIComponent(tenantId)}/operations`);if(generation!==tenantDetailGeneration)return;
  const investigation=investigationResult.status===200&&investigationResult.data.investigation?.tenantId===tenantId?investigationResult.data.investigation:null;
  const batchRows = d.batches.map((b) =>
    `<tr><td>${esc(b.kind)}</td><td>${Number(b.points)}</td><td>${Number(b.remaining)}</td><td>${esc(b.expiresAt ? new Date(b.expiresAt).toLocaleDateString('ar-EG') : 'بدون انتهاء')}</td></tr>`).join('');
  const ledgerRows = d.recentLedger.map((l) =>
    `<tr><td>${esc(l.actionKey)}</td><td>${Number(l.points)}</td><td>${esc(new Date(l.createdAt).toLocaleString('ar-EG'))}</td></tr>`).join('');
  const topupRows = d.topups.map((p) =>
    `<tr><td>${Number(p.points)}</td><td>${esc(p.status)}</td><td>${esc(new Date(p.createdAt).toLocaleString('ar-EG'))}</td></tr>`).join('');
  $('tenantDetail').innerHTML =
    `<div class="card">
       <h3>دفاتر: ${esc(d.tenant.businessName)}</h3>
       <p class="mut">الرصيد الحالي: ${Number(d.balance)} نقطة — تعارضات حجز مفتوحة: ${d.openBookingHolds} — أدلة إيصالات محجوزة: ${d.heldReceiptEvidence}</p>
       <h4>فحص العمليات، قراءة فقط</h4>
       <p class="mut">هذه حالات مسجلة محليًا، لا تثبت التسليم أو الفاتورة. لا تسوية أو استرداد أو فك حجز أو إعادة إرسال هنا. حد العرض آخر 50 لكل قائمة، وليس كل السجل.</p>
       ${renderInvestigation(investigation)}
       <h4>دفعات الرصيد</h4>
       <table><thead><tr><th>النوع</th><th>النقاط</th><th>المتبقي</th><th>الانتهاء</th></tr></thead><tbody>${batchRows || '<tr><td colspan="4" class="mut">لا دفعات</td></tr>'}</tbody></table>
       <h4>آخر الخصومات</h4>
       <table><thead><tr><th>الإجراء</th><th>النقاط</th><th>الوقت</th></tr></thead><tbody>${ledgerRows || '<tr><td colspan="3" class="mut">لا خصومات</td></tr>'}</tbody></table>
       <h4>الشحنات</h4>
       <table><thead><tr><th>النقاط</th><th>الحالة</th><th>الطلب</th></tr></thead><tbody>${topupRows || '<tr><td colspan="3" class="mut">لا شحنات</td></tr>'}</tbody></table>
     </div>`;
}

function renderInvestigation(d){
 if(!d)return '<p class="mut">تعذر تحميل الفحص. أعد فتح المتجر، لا تفترض أن الطوابير فارغة.</p>';
 const time=v=>v?esc(new Date(v).toLocaleString('ar-EG')):'غير مسجل';
 const label=v=>({caption:'كابشن',content_plan:'خطة محتوى',plan:'خطة',reply:'رد',inference:'استدلال',other:'إجراء آخر',charged:'خُصم ولم تحفظ النتيجة',completed:'نتيجة محفوظة',failed_refunded:'فشل مع استرداد مسجل',failed_suspended:'فشل واسترداد معلق',unknown:'نتيجة غير معروفة',prepared:'مجهّز محليًا',leased:'محجوز للمعالجة',accepted:'قبول مسجل',sent:'إرسال مسجل',delivered:'تسليم مسجل',read:'قراءة مسجلة',rejected:'رفض مسجل',failed:'فشل مسجل',cancelled:'ملغي',local_fixture:'دليل محلي تجريبي','conflicting-receipts':'إيصالات متعارضة','failure-superseded-by-delivery-evidence':'تسليم لاحق بعد فشل','receipt-on-terminal-state':'إيصال لحالة نهائية','other-held-evidence':'دليل آخر يحتاج مراجعة'})[v]||v;
 const more=key=>d.hasMore[key]?'<p class="mut">توجد سجلات أقدم غير معروضة.</p>':'';
 return `<p class="mut">وقت الفحص: ${time(d.checkedAt)}</p><h5>عمليات رصيد الاستخدام</h5>${d.operations.map(o=>`<article class="investigationRow"><b dir="ltr">${esc(o.id)}</b><p>${esc(label(o.kind))} · ${esc(label(o.status))} · ${esc(o.chargedPoints)} نقطة مجمدة عند الخصم</p><p>${o.needsReview?'تحتاج مراجعة بشرية، لا استرداد تلقائي هنا':'لا توجد إشارة تعليق وفق مهلة 15 دقيقة'}</p><p class="mut">${time(o.createdAt)}</p><p class="mut">انتهاء مهلة المعالجة: ${time(o.leaseExpiresAt)}</p></article>`).join('')||'<p class="mut">لا عمليات مسجلة.</p>'}${more('operations')}<h5>حالات الصادر المحلي</h5>${d.outbound.map(o=>`<article class="investigationRow"><b>#${esc(o.id)}</b><p>${esc(label(o.state))} · ${esc(label(o.evidenceMode))}</p><p>${o.held?'دليل محجوز: '+esc(label(o.holdCategory)):'بلا علامة حجز مسجلة'}</p><p class="mut">${time(o.updatedAt)}</p></article>`).join('')||'<p class="mut">لا حالات صادر مسجلة.</p>'}${more('outbound')}<h5>تعارضات حجز مفتوحة</h5>${d.bookingConflicts.map(o=>`<article class="investigationRow"><b dir="ltr">${esc(o.id)}</b><p>${esc(o.status)} · ${time(o.createdAt)}</p><p class="mut">قرار الموعد للتاجر في شاشة تسوية التقويم، لا إلغاء هنا.</p></article>`).join('')||'<p class="mut">لا تعارضات مفتوحة مسجلة.</p>'}${more('bookingConflicts')}`;
}

function showChange() {
  $('loginView').classList.add('hidden');
  $('consoleView').classList.add('hidden');
  $('changePassForm').classList.remove('hidden');
}

let mfaEnrolling = false;
async function showMfa(enroll) {
  mfaEnrolling = enroll;
  $('loginView').classList.add('hidden'); $('consoleView').classList.add('hidden');
  $('mfaForm').classList.remove('hidden'); $('mfaCode').value = '';
  $('mfaIntro').textContent = enroll ? 'لازم تفعّل التحقق بخطوتين قبل ما تدخل.' : 'اكتب الكود من تطبيق المصادقة.';
  $('mfaEnrollBox').classList.toggle('hidden', !enroll);
  if (enroll) {
    const r = await api('/api/mfa/enroll', { method: 'POST', body: '{}' });
    if (r.status === 200) $('mfaSecret').textContent = r.data.secret; else msg('mfaMsg', r.data.error || 'حصل خطأ', false);
  }
}
async function mfaSubmit() {
  const { status, data } = await api(mfaEnrolling ? '/api/mfa/confirm' : '/api/mfa/verify', { method: 'POST', body: JSON.stringify({ code: $('mfaCode').value.trim() }) });
  if (status !== 200) return msg('mfaMsg', data.error || 'حصل خطأ', false);
  $('mfaForm').classList.add('hidden'); msg('mfaMsg', '', true);
  enter();
}

async function doChangePassword() {
  const { status, data } = await api('/api/account/password', { method: 'POST', body: JSON.stringify({ currentPassword: $('cpCur').value, newPassword: $('cpNew').value }) });
  if (status !== 200) return msg('cpMsg', data.error || 'حصل خطأ', false);
  token = data.token; sessionStorage.setItem('wk_admin_token', token);
  authGen++;
  $('changePassForm').classList.add('hidden');
  msg('cpMsg', '', true);
  enter();
}

async function doLogin() {
  const { status, data } = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: $('email').value.trim(), password: $('pass').value }) });
  if (status !== 200) return msg('loginMsg', data.error || 'حصل خطأ', false);
  token = data.token; sessionStorage.setItem('wk_admin_token', token);
  authGen++;
  if (data.mustChangePassword) return showChange();
  enter();
}

async function loadPlatformPrompt() {
  const { status, data } = await api('/api/platform/prompts');
  if (status !== 200) return;
  $('platBoundary').textContent = 'الحدود الثابتة: ' + (data.safetyBoundary || '');
  $('platPrompt').value = data.salesPrompt || '';
  $('platPromptState').textContent = data.isDefault ? 'القيمة الافتراضية المدمجة — أول حفظ ينشئ نسخة المنصة' : 'نسخة منصة محفوظة';
}

async function savePlatformPrompt() {
  const { status, data } = await api('/api/platform/prompts', { method: 'PUT', body: JSON.stringify({ salesPrompt: $('platPrompt').value }) });
  if (status !== 200) return msg('msg', data.error || 'فشل الحفظ', false);
  $('platPromptState').textContent = 'نسخة منصة محفوظة';
  msg('msg', 'حُفظ الموجّه المنصّي — يسري على الردود المقترحة الجديدة', true);
}

async function loadPending() {
  const { data } = await api('/api/platform/topups');
  window._topups = (data.topups || []).map((t) => t.id);
  $('pendingList').innerHTML = (data.topups || []).map((t, ti) =>
    `<div class="card">
       <div class="row"><b>${esc(t.businessName)}</b><span>${Number(t.points)} نقطة</span></div>
       <p class="mut">${esc(t.note || 'بدون ملاحظة')} — ${esc(new Date(t.createdAt).toLocaleString('ar-EG'))}</p>
       <div class="row">
         <button data-action="decide" data-idx="${ti}" data-decision="approve">اعتماد رصيد يدوي تجريبي</button>
         <button class="ghost" data-action="decide" data-idx="${ti}" data-decision="reject">رفض</button>
       </div>
     </div>`
  ).join('') || '<div class="card"><p class="mut">لا طلبات معلقة حاليًا</p></div>';
}

async function decide(id, decision) {
  const { status, data } = await api(`/api/platform/topups/${id}/${decision}`, { method: 'POST', body: '{}' });
  msg('msg', status === 200 ? (decision === 'approve' ? 'تم الاعتماد وأُضيف الرصيد للتاجر' : 'تم رفض الطلب') : (data.error || 'حصل خطأ'), status === 200);
  loadPending();
}

function logout() {
  authGen++; // قبل النداء: استجابته نفسها تصبح قديمة ولا تلمس الواجهة
  apiRaw('/api/logout', { method: 'POST', body: '{}' });
  clearSensitiveState();
  sessionStorage.removeItem('wk_admin_token'); token = '';
  $('consoleView').classList.add('hidden'); $('loginView').classList.remove('hidden');
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'decide') return decide(window._topups[Number(el.dataset.idx)], el.dataset.decision);
  if (a === 'tenantDetail') return tenantDetail(window._tenants[Number(el.dataset.idx)]);
  const fn = { doLogin, doChangePassword, mfaSubmit, logout, savePrompt: savePlatformPrompt }[a];
  if (fn) fn();
});

if (token) enter();

const _el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;};
async function loadPricing(){const box=$('pricingBox');if(!box)return;const{status,data}=await api('/api/platform/pricing');if(status!==200){box.textContent=data.error||'حصل خطأ';return;}
 const names={'assistant-reply':'رد المساعد',caption:'كابشن','studio-stage':'مرحلة ستوديو',image:'صورة','content-plan':'خطة محتوى',video:'فيديو'};
 box.replaceChildren();const msg=_el('p','mut','');msg.setAttribute('role','status');
 const save=async(body,btn)=>{btn.disabled=true;const r=await api('/api/platform/pricing',{method:'PUT',body:JSON.stringify(body)});btn.disabled=false;if(r.status===200){msg.textContent='اتحفظ ✓';loadPricing();loadRevenue();}else msg.textContent=r.data?.message||r.data?.error||'مقبولش القيمة دي';};
 box.append(_el('h3',null,'سعر كل إجراء (بالنقاط)'));
 for(const r of data.priceTable){const row=_el('div','row');const a=_el('span',null,names[r.action]||r.action);const inp=_el('input');inp.type='number';inp.step='0.05';inp.min='0.05';inp.max='1000';inp.value=r.points;inp.setAttribute('aria-label',names[r.action]||r.action);const b=_el('button','ghost','احفظ');b.addEventListener('click',()=>save({kind:'action',key:r.action,points:Number(inp.value)},b));row.append(a,inp,b,_el('small','mut',r.status==='owner-set'?'سعرك':'(افتراضي '+r.defaultPoints+')'));box.append(row);}
 box.append(_el('h3',null,'سعر الباقات بالجنيه'));
 for(const k of data.topupPacks){const row=_el('div','row');const a=_el('span',null,k.points+' نقطة');const inp=_el('input');inp.type='number';inp.step='1';inp.min='0';inp.placeholder='السعر بالجنيه';inp.value=k.egp??'';inp.setAttribute('aria-label','سعر باقة '+k.points);const b=_el('button','ghost','احفظ');b.addEventListener('click',()=>save({kind:'pack',key:k.points,egp:Number(inp.value)},b));row.append(a,inp,b);box.append(row);}
 box.append(_el('p','mut','الباقات: '+data.topupPacks.map(k=>k.points).join(' / ')+' نقطة، صلاحية كل شحنة '+data.topupValidityDays+' يوم. رصيد التجربة '+data.trial.points+' نقطة لمدة '+data.trial.validityDays+' يوم. التغيير بيتطبق على الخصومات الجاية بس، وكل تغيير بيتسجل.'),msg);}
async function loadRevenue(){const box=$('revenueBox');if(!box)return;const{status,data}=await api('/api/platform/revenue');if(status!==200){box.textContent=data.error||'حصل خطأ';return;}
 box.replaceChildren();const g=_el('div','row wrap');for(const[l,v]of[['المتاجر',data.stores],['شحنات منتظرة قرارك',data.pendingCount],['نقاط اتباعت (معتمدة)',data.approvedPoints],['إيراد معتمد بالجنيه',data.approvedEgp==null?'حدد سعر الباقات':data.approvedEgp],['نقاط اتصرفت آخر 30 يوم',data.pointsUsedLast30Days]]){const c=_el('div','card');c.append(_el('small','mut',l),_el('b',null,String(v)));g.append(c);}
 box.append(g);if(data.months.length){box.append(_el('h3',null,'شهر بشهر'));for(const m of data.months){const row=_el('div','row');row.append(_el('span',null,m.month),_el('b',null,m.topups+' شحنة · '+m.points+' نقطة'+(data.approvedEgp==null?'':' · '+m.egp+' جنيه')));box.append(row);}}else box.append(_el('p','mut','لسه مفيش شحنات معتمدة.'));}
document.addEventListener('click',()=>{},{once:true});
const _lp=typeof loadPending==='function'?loadPending:null;if(_lp){loadPending=async function(){await _lp();loadPricing();loadRevenue();};}
