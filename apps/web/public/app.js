// وكيل — منطق الواجهة. بلا معالجات inline: كل التفاعل عبر data-action ومستمع مفوّض (CSP بلا unsafe-inline).
const SECTIONS = [['inbox','vInbox'],['comments','vComments'],['orders','vOrders'],['products','vProducts'],['ads','vAds'],['calendar','vCalendar'],['bookings','vBookings'],['assistant','vAssistant'],['automation','vAutomation'],['billing','vBilling'],['settings','vSettings']];
let token = sessionStorage.getItem('wk_token') || '';
let tenantId = sessionStorage.getItem('wk_tenant') || '';

const $ = (id) => document.getElementById(id);
// كل قيمة من المستخدم/الخادم تمر هنا قبل إدراجها في HTML — بلا استثناء.
const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
// مراجعة 79: لا افتراض لأرقام صحيحة من الخادم — طبيعة الرقم تُتحقق عند العرض والقيمة تُهروب دائمًا
const numOrQ = (v) => { const n = Number(v); return Number.isFinite(n) ? n : '؟'; };
// جيل الهوية (مراجعة 141): عدّاد رتيب يزيد عند كل انتقال هوية/مستأجر (دخول،
// خروج، تبديل). كل استجابة api بدأت قبل الزيادة تُرمى StaleResponseError قبل أي
// كتابة DOM/كاش — آلية مركزية واحدة تغطي كل مسارات الجلب والتحديث (لا حُرّاس
// مبعثرين)، وتعادل رمز|مستأجر وحده كان يفوت دورات أ←ب←أ. الرمية تُبتلع في
// معالج unhandledrejection ولا تلمس الواجهة؛ والكتابات لا تُعاد أبدًا — استمرار
// الطفرة بعد انتقال الهوية يُهمل (الكتابة نفسها تمت في جهتها قبل الانتقال).
let authGen = 0;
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
  try {
    const r = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) } });
    const data = await r.json().catch(() => null);
    if (r.status >= 500) return { status: r.status, data: { error: opts.method && opts.method !== 'GET' ? 'تعذر التحقق من نتيجة الحفظ بسبب خطأ بالخادم. أعد تحميل الحالة قبل المحاولة.' : 'تعذر تحميل الحالة بسبب خطأ بالخادم. حاول إعادة التحميل.' } };
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { status: 502, data: { error: 'استجابة غير صالحة. لم نتمكن من التحقق من الحالة.' } };
    if (r.status >= 200 && r.status < 300) {
      let valid = true;
      if (/\/prompts$/.test(path) && !path.includes('/platform/')) {
        valid = typeof data.merchantInstruction === 'string' && typeof data.isDefault === 'boolean';
        if (!opts.method || opts.method === 'GET') valid = valid && typeof data.platformPrompt === 'string' && typeof data.safetyBoundary === 'string' && typeof data.isDefault === 'boolean' && typeof data.platformIsDefault === 'boolean' && (data.updatedAt === null ? data.isDefault === true : typeof data.updatedAt === 'string' && Number.isFinite(Date.parse(data.updatedAt)));
      }
      if (/\/onboarding$/.test(path)) valid = Array.isArray(data.steps) && data.steps.length === 7
        && data.steps.every(s => s && ['store_profile','first_product','stock_alert','nabih_prompt','payment_instructions','channel_link','quotes_boundary'].includes(s.key) && ['confirm','derived'].includes(s.kind) && typeof s.done === 'boolean')
        && new Set(data.steps.map(s=>s.key)).size === 7
        && data.steps.every(s => s.kind === (['store_profile','quotes_boundary'].includes(s.key) ? 'confirm' : 'derived'))
        && Number.isInteger(data.doneCount) && data.doneCount === data.steps.filter(s=>s.done).length && data.total === 7
        && data.complete === (data.doneCount === 7) && typeof data.dismissed === 'boolean' && typeof data.canManage === 'boolean';
      if (/\/onboarding\/dismiss$/.test(path)) valid = data.dismissed === true;
      if (!valid) return { status: 502, data: { error: 'استجابة غير مكتملة. النتيجة غير متحققة، أعد تحميل الحالة قبل المحاولة.' } };
    }
    return { status: r.status, data };
  } catch {
    return { status: 0, data: { error: 'انقطع الاتصال. النتيجة غير متحققة، أعد تحميل الحالة قبل المحاولة.' } };
  }
};
const localizedMessages = new Map();
function localizedMsg(id,key,ok,vars={}) { msg(id,tr(key,vars),ok); localizedMessages.set(id,{key,ok,vars,authGen,tenantId}); }
const msg = (id, text, ok) => { localizedMessages.delete(id); const el = $(id); el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); };

function showTab(t) {
  $('tabLogin').classList.toggle('on', t === 'login');
  $('tabSignup').classList.toggle('on', t === 'signup');
  $('loginForm').classList.toggle('hidden', t !== 'login');
  $('signupForm').classList.toggle('hidden', t === 'login');
}

async function doSignup() {
  const { status, data } = await api('/api/signup', { method: 'POST', body: JSON.stringify({ email: $('suEmail').value.trim(), password: $('suPass').value, businessName: $('suBiz').value.trim(), name: $('suName').value.trim() }) });
  if (status !== 201) return msg('authMsg', data.error || tr('errGeneric'), false);
  authGen++;
  token = data.token; tenantId = data.tenantId;
  sessionStorage.setItem('wk_token', token); sessionStorage.setItem('wk_tenant', tenantId);
  sessionStorage.setItem('wk_email', $('suEmail').value.trim());
  enterDash();
}

async function doLogin() {
  const { status, data } = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: $('liEmail').value.trim(), password: $('liPass').value }) });
  if (status !== 200) return msg('authMsg', data.error || tr('errGeneric'), false);
  authGen++;
  token = data.token; sessionStorage.setItem('wk_token', token);
  sessionStorage.setItem('wk_email', $('liEmail').value.trim());
  if (data.mustChangePassword) {
    $('changePassForm').classList.remove('hidden');
    $('loginForm').classList.add('hidden'); $('signupForm').classList.add('hidden');
    return msg('authMsg', tr('authTempPass'), false);
  }
  const t = await api('/api/tenants');
  if (!t.data.tenants?.length) return msg('authMsg', tr('authNoTenant'), false);
  tenantId = t.data.tenants[0].id; sessionStorage.setItem('wk_tenant', tenantId);
  enterDash();
}

async function doChangePassword() {
  const { status, data } = await api('/api/account/password', { method: 'POST', body: JSON.stringify({ currentPassword: $('cpCur').value, newPassword: $('cpNew').value }) });
  if (status !== 200) return msg('authMsg', data.error || tr('errGeneric'), false);
  authGen++;
  token = data.token; sessionStorage.setItem('wk_token', token);
  msg('authMsg', tr('authPassChanged'), true);
  const t = await api('/api/tenants');
  if (t.data.tenants?.length) { tenantId = t.data.tenants[0].id; sessionStorage.setItem('wk_tenant', tenantId); enterDash(); }
  else location.reload();
}

let accountPasswordBusy=false;
async function changeAccountPassword(){
 if(accountPasswordBusy)return;
 const currentPassword=$('apCurrent').value,newPassword=$('apNew').value;
 if(!currentPassword||newPassword.length<8)return localizedMsg('apMsg','accountPasswordInvalid',false);
 if(newPassword!==$('apConfirm').value)return localizedMsg('apMsg','accountPasswordMismatch',false);
 const gen=authGen;accountPasswordBusy=true;$('apSave').disabled=true;localizedMsg('apMsg','accountPasswordWorking',true);
 try{const {status,data}=await api('/api/account/password',{method:'POST',body:JSON.stringify({currentPassword,newPassword})});
 if(gen!==authGen)return;
 for(const id of ['apCurrent','apNew','apConfirm'])$(id).value='';
 if(status!==200||data.changed!==true||typeof data.token!=='string'||!data.token)return localizedMsg('apMsg',status===401?'accountPasswordWrong':status===0||status>=500||status===200?'accountPasswordUnknown':'accountPasswordFailed',false);
 authGen++;clearSensitiveState();token=data.token;sessionStorage.setItem('wk_token',token);sessionStorage.setItem('wk_password_changed','1');location.reload();
 }finally{if(gen===authGen){accountPasswordBusy=false;$('apSave').disabled=false;}}
}
async function enterDash() {
  $('authView').classList.add('hidden'); $('dashView').classList.remove('hidden');
  const myEmail = sessionStorage.getItem('wk_email') || '';
  $('userEmail').textContent = myEmail;
  if ($('accountInfo')) $('accountInfo').textContent = myEmail;
  // شريط الأقسام ظهر الآن — أعد حساب تلميح التمرير بعد أن كانت المقاسات صفرًا واللوحة مخفية
  requestAnimationFrame(hdNavFade);
  const t = await api('/api/tenants');
  if(sessionStorage.getItem('wk_password_changed')){sessionStorage.removeItem('wk_password_changed');showView('account');localizedMsg('apMsg','accountPasswordDone',true);}
  const mine = t.data.tenants?.find((x) => x.id === tenantId);
  $('bizName').textContent = mine ? mine.businessName : '';
  if ($('duName')) {
    $('duName').textContent = mine ? mine.businessName : '';
    $('duSub').textContent = $('userEmail').textContent;
    $('duAvatar').textContent = (($('userEmail').textContent || '?').trim()[0] || '?');
  }
  const sel = $('tenantSel');
  if (sel && t.data.tenants?.length) {
    sel.innerHTML = t.data.tenants.map((x) => `<option value="${esc(x.id)}"${x.id === tenantId ? ' selected' : ''}>${esc(x.businessName)}</option>`).join('');
    sel.onchange = () => { authGen++; clearSensitiveState(); sessionStorage.setItem('wk_tenant', sel.value); location.reload(); };
  }
  $('secList').innerHTML = SECTIONS.map(([k, kk]) => `<label class="pill"><input type="checkbox" class="wauto" value="${k}"> ${tr(kk)}</label>`).join('');
  refreshBalance();
  loadMyTopups();
  loadProducts();
  loadStockAlerts();
  loadOrders();
  loadConversations();
  loadPlans();
  loadChannels();
  loadGovernorates();
  loadOnboarding();
}

const STATUS_AR = { pending_review: 'stPending', approved: 'stApproved', rejected: 'stRejected' };

let lastTopups = null;
let commentsData = [];
let commentsTruncated = false;
let autoRulesData = [];
let topupNextCursor=null,topupAsOf=null,topupListGen=0;
async function loadMyTopups(more=false){const cursor=more?topupNextCursor:null;if(more&&!cursor)return;const gen=++topupListGen;$('topupMore').disabled=true;try{const {status,data}=await api(`/api/tenants/${tenantId}/credits/topups${cursor?'?cursor='+encodeURIComponent(cursor):''}`);if(gen!==topupListGen)return;if(status!==200){$('topupScope').textContent=data.error||tr('errGeneric');return;}lastTopups=more?[...(lastTopups||[]),...(data.topups||[]).filter(t=>!lastTopups.some(x=>x.id===t.id))]:data.topups||[];topupNextCursor=data.nextCursor||null;topupAsOf=data.asOf;renderTopups();}finally{if(gen===topupListGen)$('topupMore').disabled=false;}}
function renderTopups(){
 $('topupMore').hidden=!topupNextCursor;$('topupScope').textContent=tr('topupLoaded',{n:(lastTopups||[]).length})+(topupAsOf?' · '+new Date(topupAsOf).toLocaleString(dtLocale()):'');
 $('myTopups').innerHTML=(lastTopups||[]).map(tp=>`<div class="msgBox"><div class="row"><span>${Number(tp.points)} ${tr('ptsUnit')}</span><span class="pill">${STATUS_AR[tp.status]?tr(STATUS_AR[tp.status]):esc(tp.status)}</span></div><div class="mut"><bdi>${esc(tp.note)}</bdi></div><div class="mut small"><bdi>${esc(new Date(tp.createdAt).toISOString())}</bdi></div></div>`).join('')||`<p class="mut">${tr('noTopups')}</p>`;
}

let lastStatement = null,usageGeneration=0;
document.addEventListener('input',e=>{if(['usageFrom','usageTo'].includes(e.target.id)){usageGeneration++;lastStatement=null;$('usageStatement').innerHTML='';msg('usageMsg','',true);}});
async function loadUsageStatement(reset=false) {
 const generation=++usageGeneration,auth=authGen,tenant=tenantId;
 const fromEl=$('usageFrom'),toEl=$('usageTo');if(reset){fromEl.value='';toEl.value='';}
 const from=fromEl.value,to=toEl.value;lastStatement=null;$('usageStatement').innerHTML='';msg('usageMsg','',true);
 let suffix='';if(from||to){if(!from||!to||!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from<'0001-01-01'||to>'9998-12-31'||from>to||!fromEl.validity.valid||!toEl.validity.valid){msg('usageMsg',tr('usageInvalid'),false);return;}const end=new Date(to+'T00:00:00Z');end.setUTCDate(end.getUTCDate()+1);suffix='?from='+encodeURIComponent(from+'T00:00:00Z')+'&to='+encodeURIComponent(end.toISOString());}
 const {status,data}=await api(`/api/tenants/${tenant}/usage-statement${suffix}`);
 if(generation!==usageGeneration||auth!==authGen||tenant!==tenantId||from!==fromEl.value||to!==toEl.value)return;
 if(status!==200||!data.statement){msg('usageMsg',data.error||data.message||tr('errGeneric'),false);return;}
 lastStatement=data.statement;renderUsageStatement();
}
function renderUsageStatement() {
  const s = lastStatement;if(!s)return;
  const loc = dtLocale();
  const fmtD = (v) => (v ? new Date(v).toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : tr('usageNoExpiry'));
  const kindL = (k) => (document.documentElement.lang==='en' ? { trial: 'Trial', topup: 'Top-up', refund: 'Refund' } : { trial: 'تجريبي', topup: 'شحن', refund: 'استرداد' })[k] || k;
  const bd = (v) => '<bdi class="usageBoundary" title="' + esc(new Date(v).toISOString()) + ' UTC">' + esc(fmtD(v)) + '</bdi>';
  const actRows = (s.byAction || []).map((a) =>
    `<tr><td><bdi>${esc(a.actionKey)}</bdi></td><td>${Number(a.count)}</td><td>${Number(a.points)}</td></tr>`).join('');
  const dayRows = (s.byDay || []).map((d) =>
    `<tr><td><bdi>${esc(String(d.day).slice(0,10))}</bdi></td><td>${Number(d.count)}</td><td>${Number(d.points)}</td></tr>`).join('');
  const batchRows = (s.batches || []).map((b) =>
    `<tr><td>${esc(kindL(b.kind))}</td><td>${Number(b.points)}</td><td>${Number(b.remaining)}</td><td>${esc(fmtD(b.expiresAt))}</td></tr>`).join('');
  $('usageStatement').innerHTML =
    `<p class="mut fs12">${tr('usageWindow', { from: bd(s.from), to: bd(s.to) })} · ${tr('usageTotal', { n: Number(s.totalPoints) })}</p>
     <h3>${tr('usageByAction')}</h3>
     <table><thead><tr><th>${tr('usageColAction')}</th><th>${tr('usageColCount')}</th><th>${tr('usageColPoints')}</th></tr></thead><tbody>${actRows || `<tr><td colspan="3" class="mut">${tr('usageEmpty')}</td></tr>`}</tbody></table>
     <h3>${tr('usageByDay')}</h3>
     <table><thead><tr><th>${tr('usageColDay')}</th><th>${tr('usageColCount')}</th><th>${tr('usageColPoints')}</th></tr></thead><tbody>${dayRows || `<tr><td colspan="3" class="mut">${tr('usageEmpty')}</td></tr>`}</tbody></table>
     <h3>${tr('usageBatches')}</h3>
     <table><thead><tr><th>${tr('usageColKind')}</th><th>${tr('usageColPoints')}</th><th>${tr('usageColRemaining')}</th><th>${tr('usageColExpiry')}</th></tr></thead><tbody>${batchRows || `<tr><td colspan="4" class="mut">${tr('usageNoBatches')}</td></tr>`}</tbody></table>`;
}

async function refreshBalance() {
  const { status, data } = await api(`/api/tenants/${tenantId}/credits/balance`);
  if (status === 401) return logout();
  $('balance').textContent = data.balance ?? '—';
  if ($('ovBalance')) $('ovBalance').textContent = data.balance ?? '—';
  if ($('drawerBalanceVal')) $('drawerBalanceVal').textContent = String(data.balance ?? '—');
}

async function doTopup() {
  const { status, data } = await api(`/api/tenants/${tenantId}/credits/topups`, { method: 'POST', body: JSON.stringify({ points: Number($('pack').value), note: $('topNote').value.trim() }) });
  if (status === 201) { msg('topMsg', tr('topDone'), true); loadMyTopups(); }
  else msg('topMsg', data.error || tr('errGeneric'), false);
}

async function doInvite() {
  const sections = [...document.querySelectorAll('#secList input:checked')].map((c) => c.value);
  const { status, data } = await api(`/api/tenants/${tenantId}/members`, { method: 'POST', body: JSON.stringify({ email: $('memEmail').value.trim(), sections }) });
  if (status === 201) msg('memMsg', tr('memAdded'), true);
  else msg('memMsg', data.error || tr('errGeneric'), false);
}

let lastProducts = [];
let editingProduct = null;
async function loadProducts() {
  const { data } = await api(`/api/tenants/${tenantId}/products`);
  lastProducts = data.products || [];
  renderProducts();
}
function renderProducts() {
  const selProduct = $('oProduct') ? $('oProduct').value : '';
  $('prodList').innerHTML = lastProducts.map((p, i) =>
    `<div class="row m6c${p.lowStock ? ' lowStock' : ''}"><span><bdi>${esc(p.title)}</bdi>${p.lowStock ? ` <span class="pill warn">${tr('lowStock')}</span>` : ''}</span><span class="mut">${p.kind === 'service' ? tr('prodServiceMeta', {price:Number(p.price),duration:Number(p.durationMinutes)}) : tr('prodMeta', { price: Number(p.price), stock: Number(p.stock) })}</span>
     ${p.kind !== 'service' ? `<label class="thresholdField" for="th-${esc(p.id)}"><span>${tr('thPh')}</span><input id="th-${esc(p.id)}" class="ghost" type="number" min="0" step="1" placeholder="${tr('thPh')}" value="${p.lowStockThreshold ?? ''}"></label>
     <button class="ghost w90" data-action="setThreshold" data-idx="${i}">${tr('saveTh')}</button>` : ''}
     <button class="ghost" data-action="editCatalogProduct" data-idx="${i}">${tr(p.kind==='service'?'editServicePrice':'editProduct')}</button>
     <button class="ghost w130" data-action="genCaptionIdx" data-idx="${i}">${tr('capMock')}</button></div>`
  ).join('') || `<p class="mut">${tr('noProducts')}</p>`;
  renderProductEditor();
  $('oProduct').innerHTML = lastProducts.map((p) => `<option value="${esc(p.id)}">${esc(p.title)} — ${tr('amountEGP', { n: Number(p.price) })}</option>`).join('');
  if (selProduct && lastProducts.some((p) => String(p.id) === selProduct)) $('oProduct').value = selProduct;
}
function renderProductEditor() {
  const box=$('productEditor'); if(!box)return;
  const p=editingProduct;
  box.innerHTML=p?`<h3>${tr(p.kind==='service'?'editServicePrice':'editProduct')}</h3><label for="editTitle">${tr('pTitlePh')}</label><input id="editTitle" value="${esc(p.draftTitle)}"><label for="editPrice">${tr('pPricePh')}</label><input id="editPrice" type="number" min="0" step="0.01" value="${esc(p.draftPrice)}">${p.kind==='service'?`<label for="editDuration">${tr('pDurationPh')}</label><input id="editDuration" type="number" min="5" max="480" step="1" value="${esc(p.draftDuration)}">`:`<label for="editStock">${tr('pStockPh')}</label><input id="editStock" type="number" min="0" step="1" value="${esc(p.draftStock)}">`}<p class="mut">${tr('editProductNote')}</p><button data-action="saveCatalogProduct">${tr('saveProduct')}</button><button class="ghost" data-action="cancelCatalogEdit">${tr('cancelProductEdit')}</button>`:'';
  box.classList.toggle('hidden',!p);
}
function editCatalogProduct(i) { const p=lastProducts[i]; if(!p)return; editingProduct={...p,draftTitle:p.title,draftPrice:String(p.price),draftStock:String(p.stock),draftDuration:String(p.durationMinutes)};renderProductEditor();$('productEditor').scrollIntoView({block:'center'}); }
document.addEventListener('input',e=>{
  if(!editingProduct)return;
  if(e.target.id==='editTitle')editingProduct.draftTitle=e.target.value;
  if(e.target.id==='editPrice')editingProduct.draftPrice=e.target.value;
  if(e.target.id==='editDuration')editingProduct.draftDuration=e.target.value;
  if(e.target.id==='editStock')editingProduct.draftStock=e.target.value;
});
async function saveCatalogProduct() {
  if(!editingProduct)return;
  const p=editingProduct, body={title:$('editTitle').value.trim(),price:Number($('editPrice').value),expected:{title:p.title,price:Number(p.price),...(p.kind==='service'?{durationMinutes:Number(p.durationMinutes)}:{stock:Number(p.stock)})}};
  if(p.kind==='service')body.durationMinutes=Number($('editDuration').value);
  if(p.kind!=='service')body.stock=Number($('editStock').value);
  if(!$('editTitle').value.trim() || !$('editPrice').value.trim() || (p.kind!=='service'&&!$('editStock').value.trim()) || (p.kind==='service'&&!$('editDuration').value.trim()))return localizedMsg('pMsg','editValuesRequired',false);
  const {status,data}=await api(`/api/tenants/${tenantId}/products/${encodeURIComponent(p.id)}`,{method:'PATCH',body:JSON.stringify(body)});
  if(status!==200)return msg('pMsg',data.error||tr('errGeneric'),false);
  editingProduct=null;renderProductEditor();localizedMsg('pMsg','productUpdated',true);loadProducts();loadStockAlerts();
}
// Isolate each CSV field visually without changing the bytes sent for parsing.
const csvRaw = text => text.replace(/[\u2066-\u2069]/g,'');
function isolateCsvFields(text) {
  text=csvRaw(text);let out='\u2066',quoted=false;
  for(let i=0;i<text.length;i++) {const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){out+='""';i++;continue;}quoted=!quoted;}
    if(!quoted&&(c===','||c==='\n'||c==='\r'))out+='\u2069'+c+'\u2066';else out+=c;}
  return out+'\u2069';
}
let catalogPreview = null;
let catalogStatus = null;
function catalogMsg(key,ok,args={}) {catalogStatus={key,ok,args};msg('ciMsg',tr(key,args),ok);}
function clearCatalogPreview() {
  catalogPreview = null;
  if ($('ciCommit')) { $('ciCommit').disabled = true; $('ciCommit').hidden = true; }
  if ($('ciPreview')) $('ciPreview').replaceChildren();
}
function renderCatalogPreview() {
  if (!catalogPreview) return;
  $('ciPreview').innerHTML = `<p class="mut">${tr('ciReview',{n:catalogPreview.count})}</p>` + catalogPreview.rows.map(r=>`<div class="row m6c" data-ci-row><bdi>${esc(r.title)}</bdi><span>${tr('amountEGP',{n:r.price})}</span><span>${tr('ciRow',{s:r.stock,t:r.lowStockThreshold===null?'∅':r.lowStockThreshold})}</span></div>`).join('');
}
async function exportCatalog() {
  const {status,data}=await api(`/api/tenants/${tenantId}/catalog-import/export`);
  if(status!==200||typeof data.csv!=='string')return msg('ciMsg',data.error||tr('errGeneric'),false);
  const url=URL.createObjectURL(new Blob(['\uFEFF'+data.csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='onenest-goods-catalog.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  catalogMsg('ciExportDone',true,{n:data.count,s:data.excludedServices});
}
async function downloadCatalogTemplate() {
  const {status,data}=await api(`/api/tenants/${tenantId}/catalog-import/template`);
  if(status!==200||typeof data.csv!=='string') return msg('ciMsg',data.error||tr('errGeneric'),false);
  const url=URL.createObjectURL(new Blob(['\uFEFF'+data.csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='onenest-catalog-template.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function previewCatalogImport() {
  catalogStatus=null;clearCatalogPreview();const csv=csvRaw($('ciCsv').value);$('ciCsv').value=isolateCsvFields(csv);
  const {status,data}=await api(`/api/tenants/${tenantId}/catalog-import/preview`,{method:'POST',body:JSON.stringify({csv})});
  if(csvRaw($('ciCsv').value)!==csv)return;
  const valid=status===200&&typeof data.importId==='string'&&data.goodsOnly===true&&data.currency==='EGP'&&Array.isArray(data.rows)&&data.count===data.rows.length&&data.count>0&&data.count<=200&&data.rows.every(r=>typeof r.title==='string'&&Number.isFinite(r.price)&&Number.isInteger(r.stock)&&(r.lowStockThreshold===null||Number.isInteger(r.lowStockThreshold)));
  if(!valid)return msg('ciMsg',data.error||tr('errGeneric'),false);
  catalogPreview=data;renderCatalogPreview();$('ciCommit').disabled=false;$('ciCommit').hidden=false;catalogMsg('ciReady',true);
}
async function commitCatalogImport() {
  if(!catalogPreview)return;catalogStatus=null;const reviewed=catalogPreview;clearCatalogPreview();
  const {status,data}=await api(`/api/tenants/${tenantId}/catalog-import/commit`,{method:'POST',body:JSON.stringify({importId:reviewed.importId})});
  if(status!==200||data.importId!==reviewed.importId||data.created!==reviewed.count||data.localOnly!==true)return msg('ciMsg',data.error||tr('ciUnverified'),false);
  catalogMsg('ciDone',true,{n:data.created});loadProducts();loadStockAlerts();loadOnboarding();
}
if (typeof $('ciCsv')?.addEventListener === 'function') $('ciCsv').addEventListener('input',()=>{catalogStatus=null;clearCatalogPreview();$('ciMsg').textContent='';});
if (typeof $('ciFile')?.addEventListener === 'function') $('ciFile').addEventListener('change',async()=>{
  clearCatalogPreview();const file=$('ciFile').files[0];const gen=authGen;
  if(!file)return;if(file.size>100000)return catalogMsg('ciSize',false);
  const text=await file.text();if(gen!==authGen||$('ciFile').files[0]!==file)return;$('ciCsv').value=isolateCsvFields(text);catalogMsg('ciLoaded',true);
});

async function genCaptionIdx(i) { const p = lastProducts[i]; if (p) genCaption(p.id, p.title, p.price); }

// تنبيهات المخزون: تُحسب على الخادم عند كل قراءة؛ الحدث يُفتح عند العبور ويُغلق عند زوال الشرط.
async function setThreshold(i) {
  const p = lastProducts[i];
  if (!p) return;
  const raw = $(`th-${p.id}`).value.trim();
  const body = { lowStockThreshold: raw === '' ? null : Number(raw) };
  const { status, data } = await api(`/api/tenants/${tenantId}/products/${p.id}`, { method: 'POST', body: JSON.stringify(body) });
  if (status === 200) { localizedMsg('pMsg', body.lowStockThreshold === null ? 'thCleared' : 'thNow', true, { n: body.lowStockThreshold }); loadProducts(); loadStockAlerts(); }
  else msg('pMsg', data.error || data.message || tr('errGeneric'), false);
}

let lastAlertsData = null;
async function loadStockAlerts() {
  const { status, data } = await api(`/api/tenants/${tenantId}/stock/alerts`);
  if (status !== 200) return;
  lastAlertsData = data;
  renderAlerts();
}
function renderAlerts() {
  const data = lastAlertsData;
  if ($('ovAlerts')) $('ovAlerts').textContent = String(data.unread || 0);
  const badge = $('alertBadge');
  if (data.unread > 0) { badge.textContent = tr('badgeNew', { n: data.unread }); badge.classList.remove('hidden'); }
  else badge.classList.add('hidden');
  const hb = $('hdrBellBadge');
  if (hb) { if (data.unread > 0) { hb.textContent = String(data.unread); hb.classList.remove('hidden'); } else hb.classList.add('hidden'); }
  $('alertList').innerHTML = (data.alerts || []).map((a) =>
    `<div class="row m6c${a.readAt ? '' : ' unread'}"><span><bdi>${esc(a.title)}</bdi></span><span class="mut">${tr('alertMeta', { stock: Number(a.stock), th: Number(a.threshold) })}</span>
     ${a.readAt ? `<span class="mut">${tr('readDone')}</span>` : `<button class="ghost w90" data-action="readAlert" data-id="${esc(a.id)}">${tr('markRead')}</button>`}</div>`
  ).join('') || `<p class="mut">${tr('noAlerts')}</p>`;
  renderNeedYou();
}
async function readAlert(id) {
  await api(`/api/tenants/${tenantId}/stock/alerts/${id}/read`, { method: 'POST', body: '{}' });
  loadStockAlerts();
}

function syncProductKindFields() {
  const service = $('pKind')?.value === 'service';
  $('pStockField')?.classList.toggle('hidden', service);
  $('pDurationField')?.classList.toggle('hidden', !service);
  if ($('pStock')) $('pStock').disabled = service;
  if ($('pDuration')) $('pDuration').disabled = !service;
}
if (typeof $('pKind')?.addEventListener === 'function') $('pKind').addEventListener('change', syncProductKindFields);
syncProductKindFields();

async function addProduct() {
  const kind = $('pKind') ? $('pKind').value : 'goods';
  const body = { title: $('pTitle').value.trim(), price: Number($('pPrice').value), stock: kind === 'service' ? 0 : Number($('pStock').value || 0), kind };
  if (kind === 'service') body.durationMinutes = Number($('pDuration').value || 0);
  const { status, data } = await api(`/api/tenants/${tenantId}/products`, { method: 'POST', body: JSON.stringify(body) });
  if (status === 201) { localizedMsg('pMsg', 'prodAdded', true); loadProducts(); }
  else msg('pMsg', data.error || tr('errGeneric'), false);
}

async function genCaption(id, title, price) {
  const { data } = await api(`/api/tenants/${tenantId}/ai/caption`, { method: 'POST', body: JSON.stringify({ productTitle: title, price, idempotencyKey: 'ui-' + id + '-' + Date.now() }) });
  if (data.caption) { msg('pMsg', data.caption.text + tr(data.caption.mock ? 'capMockNote' : 'capLiveNote') + tr('capBalSuffix') + data.balance, true); refreshBalance(); }
  else msg('pMsg', data.error || tr('errGeneric'), false);
}

let lastSummary = null;
let lastSummaryInputs = null;
// هوية مسودة لكل جلسة تحرير (مراجعة 21): ضغطتان متتاليتان أو تعديل ثم إعادة حساب
// يحدّثان المسودة نفسها على الخادم، لا أوردرًا جديدًا. بعد التأكيد تُستبدل الهوية ويُمسح النموذج.
let orderDraftId = 'd-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
let summaryBusy = false;
let orderRevision=null;
function clearOrderForm() {
  ['oQty', 'oName', 'oPhone', 'oAddress', 'oLandmark', 'oNotes', 'oPayRef'].forEach((i) => { $(i).value = i === 'oQty' ? '1' : ''; });
  $('oGov').value = '';
  $('oPayment').value = 'cod';
  $('oSummary').innerHTML = '';
  lastSummary = null;
  lastSummaryInputs = null;
  orderRevision=null;
  orderDraftId = 'd-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
async function reviseOrderCard(i){
 if($('manualOrderPanel'))$('manualOrderPanel').open=true;
 const o=lastOrders[i];if(!o)return;
 const ctx={auth:authGen,tenant:tenantId};
 const{status,data}=await api(`/api/tenants/${tenantId}/orders/${o.id}/details`);
 if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
 if(status!==200||!orderDetailsValid(data.order,o.id)||!['summary','customer_confirmed'].includes(data.order.status))return msg('oMsg',tr('errGeneric'),false);
 const d=data.order;clearOrderForm();
 orderRevision={id:d.id,termsFingerprint:d.termsFingerprint,messageReview:data.messageReview};
 if(data.messageReview?.truncated){msg('oMsg',tr('errGeneric'),false);orderRevision=null;return;}
 if(data.messageReview){$('oSummary').innerHTML=`<div class="card"><h3>${tr('reviewMessages')}</h3>${data.messageReview.messages.map(m=>`<p class="prewrap">${esc(m.body)}</p>`).join('')}<label class="orderReviewCheck"><input id="oReviewAck" type="checkbox">${tr('reviewMessagesAck')}</label></div>`;}
 for(const[id,k]of [['oProduct','productId'],['oQty','qty'],['oName','customerName'],['oPhone','phone'],['oGov','governorate'],['oAddress','addressDetails'],['oLandmark','landmark'],['oNotes','notes'],['oPayment','paymentMethod'],['oPayRef','paymentReference']])$(id).value=d[k]??'';
 msg('oMsg',tr('revisionConsent'),true);$('oName').focus();
}
async function makeSummary() {
  if (summaryBusy) return;
  if(orderRevision?.messageReview&&!$('oReviewAck')?.checked)return msg('oMsg',tr('reviewMessagesAck'),false);
  summaryBusy = true;
  lastSummary = null;
  const gov = $('oGov').value.trim();
  // محافظة ناقصة = موجه اختيار (مراجعة 142)، لا خطأ «غير مدعومة» عام من الخادم
  if (!gov) { summaryBusy = false; msg('oMsg', tr('govMissing'), false); $('oGov').focus(); return; }
  const body = { productId: $('oProduct').value, qty: Number($('oQty').value), governorate: gov, customerName: $('oName').value.trim(), phone: $('oPhone').value.trim(),
    addressDetails: $('oAddress').value.trim() || undefined, landmark: $('oLandmark').value.trim() || undefined, notes: $('oNotes').value.trim() || undefined,
    paymentMethod: $('oPayment').value, paymentReference: $('oPayRef').value.trim() || undefined, ...(orderRevision?{reviseOrderId:orderRevision.id,expectedTermsFingerprint:orderRevision.termsFingerprint,...(orderRevision.messageReview?{messageReview:{messageId:orderRevision.messageReview.latestMessageId,seq:orderRevision.messageReview.latestSeq,revision:orderRevision.messageReview.revision}}:{})}:{draftId:orderDraftId}) };
  const ctx={auth:authGen,tenant:tenantId,revision:orderRevision?.id||null};
  const { status, data } = await api(`/api/tenants/${tenantId}/orders`, { method: 'POST', body: JSON.stringify(body) });
  summaryBusy = false;
  if(ctx.auth!==authGen||ctx.tenant!==tenantId||ctx.revision!==(orderRevision?.id||null))return;
  if (status !== 201 && status !== 200) { $('oSummary').innerHTML = ''; return msg('oMsg', data.error || tr('errGeneric'), false); }
  lastSummary = data.order;
  if(orderRevision){orderRevision.termsFingerprint=data.order.termsFingerprint;orderRevision.messageReview=null;}
  // لقطة الشروط المعروضة: التأكيد يقارن النموذج الحالي بها — التعديل البرمجي (بلا أحداث) لا يتجاوزها
  lastSummaryInputs = { productId: body.productId, qty: String(body.qty), governorate: body.governorate, customerName: body.customerName, phone: body.phone,
    addressDetails: body.addressDetails || '', landmark: body.landmark || '', notes: body.notes || '', paymentMethod: body.paymentMethod, paymentReference: body.paymentReference || '' };
  msg('oMsg', orderRevision?'':(data.draftExisting ? tr('summaryUpdated') : '') + tr('summaryReview'), true);
  const payM = PAYM[body.paymentMethod] ? tr(PAYM[body.paymentMethod]) : esc(body.paymentMethod || tr('payCod'));
  const payLine = body.paymentMethod === 'cod' ? tr('payLineCod', { m: payM })
    : tr('payLineTransfer', { m: payM });
  $('oSummary').innerHTML = `<div class="card cardSm">
    <div class="row"><span>${tr('odProduct')}</span><b class="summaryProduct"><bdi>${esc(data.order.productTitle ?? tr('orderTitleUnrecorded'))}</bdi></b></div>
    <div class="row"><span>${tr('sumCustomer')}</span><b><bdi>${esc(body.customerName)}</bdi> · ${esc(body.phone)}</b></div>
    <div class="mut small">${esc(body.governorate)}${body.addressDetails ? ' — ' + esc(body.addressDetails) : ''}${body.landmark ? ' — ' + esc(body.landmark) : ''}</div>
    <div class="row"><span>${tr('sumPriceQty')}</span><b>${Number(data.order.unitPrice)} × ${Number(body.qty)}</b></div>
    <div class="row"><span>${tr('sumShipping', { gov: esc(body.governorate || tr('sumOther')) })}</span><b>${tr('sumShippingVal', { n: Number(data.order.shipping) })}</b></div>
    <div class="row"><span>${tr('sumTotal')}</span><b>${tr('amountEGP', { n: Number(data.order.total) })}</b></div>
    <div class="mut small m6">${esc(payLine)}</div>
    ${orderRevision?`<p class="mut">${tr('revisionConsent')}</p>`:`<button data-action="confirmOrder">${tr('confirmBtn')}</button>`}
    <button class="ghost" data-action="discardDraft">${tr('discardBtn')}</button></div>`;
  loadOrders(); // المسودة أوردر قائم — تظهر في القائمة فورًا ومعها زر الإلغاء
}

// مراجعة 22: أي تعديل في النموذج بعد عرض الملخص يبطله — لا تأكيد على شروط لم تعد معروضة
document.addEventListener('input', (e) => {
 if(e.target.id==='inboxSearch'){inboxSearch=e.target.value;renderConvs();return;}
  if (!lastSummary || !e.target.closest || !e.target.closest('#view-orders .card')) return;
  if (['oProduct', 'oQty', 'oGov', 'oName', 'oPhone', 'oAddress', 'oLandmark', 'oNotes', 'oPayment', 'oPayRef'].includes(e.target.id)) {
    lastSummary = null;
    $('oSummary').innerHTML = '';
    msg('oMsg', tr('staleShort'), false);
  }
});
document.addEventListener('change', (e) => {
  if(e.target.id==='cmChannelFilter')return filterCommentChannel();
  if (e.target.id === 'bkServiceSel') return bkServiceChanged();
  if (!lastSummary || !e.target.id || !['oProduct', 'oGov', 'oPayment'].includes(e.target.id)) return;
  lastSummary = null;
  $('oSummary').innerHTML = '';
  msg('oMsg', tr('staleShort'), false);
});

// منتقي المحافظات من قائمة الخادم المدعومة فعلًا (مراجعة 21) بدل النص الحر
let lastGovRates = null;
async function loadGovernorates() {
  const { data } = await api(`/api/tenants/${tenantId}/shipping-rates`);
  if (!data?.rates) return;
  lastGovRates = data.rates;
  renderGovernorates();
}
function renderGovernorates() {
  const cur = $('oGov').value;
  $('oGov').innerHTML = `<option value="">${tr('govChoose')}</option>` + lastGovRates.map((r) => `<option value="${esc(r.governorate)}">${esc(r.governorate)} — ${tr('amountEGP', { n: Number(r.price) })}</option>`).join('');
  if (cur) $('oGov').value = cur;
}

// قراءة النموذج الحالي بنفس شكل اللقطة للمقارنة عند التأكيد
function orderFormInputs() {
  return { productId: $('oProduct').value, qty: String(Number($('oQty').value)), governorate: $('oGov').value.trim(), customerName: $('oName').value.trim(), phone: $('oPhone').value.trim(),
    addressDetails: $('oAddress').value.trim(), landmark: $('oLandmark').value.trim(), notes: $('oNotes').value.trim(), paymentMethod: $('oPayment').value, paymentReference: $('oPayRef').value.trim() };
}
let settingsGeneration=0;
function settingsContext(){return{auth:authGen,tenant:tenantId,generation:settingsGeneration};}
function settingsCurrent(ctx){return ctx.auth===authGen&&ctx.tenant===tenantId&&ctx.generation===settingsGeneration;}
async function loadSettings() {
  settingsGeneration++;const ctx=settingsContext();
  // سلطة واجهة موجبة صريحة: المالك فقط عندما يؤكد الخادم بـ 200 (سجل التدقيق مالك فقط).
  // 403 = عضو (قراءة فقط)؛ أي حالة أخرى (انقطاع/خطأ خادم) = تعطيل آمن بلا افتراض ملكية.
  const aud = await api(`/api/tenants/${ctx.tenant}/payment-instructions/audit`);
  if(!settingsCurrent(ctx))return;
  const isOwner = aud.status === 200;
  const known = aud.status === 200 || aud.status === 403;
  for (const id of ['memEmail', 'piVodafone', 'piInstapay', 'piCashNote']) { const el = $(id); if (el) el.disabled = !isOwner; }
  document.querySelectorAll('#secList input').forEach((x) => { x.disabled = !isOwner; });
  const invBtn = document.querySelector('[data-action="doInvite"]');
  if (invBtn) invBtn.disabled = !isOwner;
  $('teamCard').classList.toggle('roCard', !isOwner);
  $('memMsg').textContent = isOwner ? '' : (known ? tr('membersOwnerOnly') : tr('settingsRO'));
  $('memMsg').className = 'msg ' + (isOwner ? '' : (known ? '' : 'err'));
  await loadPayInstructions(isOwner,aud,ctx);if(!settingsCurrent(ctx))return;
  await loadAutoPolicy(isOwner,ctx);if(!settingsCurrent(ctx))return;
  await loadMerchantMethods(isOwner,ctx);
}
let merchantMethodsRevision=null,merchantMethodsOwner=false,merchantMethodsLoad=0,merchantMethodsIdentity=null;
async function loadMerchantMethods(isOwner,ctx=settingsContext()){
 const generation=++merchantMethodsLoad;merchantMethodsRevision=null;merchantMethodsOwner=false;
 for(const id of ['pmcfgCod','pmcfgVodafone','pmcfgInstapay','pmcfgSave'])$(id).disabled=true;
 const{status,data}=await api(`/api/tenants/${ctx.tenant}/payment-methods`);
 if(!settingsCurrent(ctx)||generation!==merchantMethodsLoad)return;
 if(status!==200||typeof data.configured!=='boolean'||!Number.isSafeInteger(data.revision)||!Array.isArray(data.methods)||data.methods.some(x=>!['cod','vodafone_cash','instapay'].includes(x))){msg('pmcfgMsg',tr('errGeneric'),false);return;}
 merchantMethodsRevision=data.revision;merchantMethodsOwner=isOwner===true;merchantMethodsIdentity={auth:authGen,tenant:tenantId};
 for(const[id,method]of [['pmcfgCod','cod'],['pmcfgVodafone','vodafone_cash'],['pmcfgInstapay','instapay']]){$(id).checked=data.methods.includes(method);$(id).disabled=!merchantMethodsOwner;}
 $('pmcfgSave').disabled=!merchantMethodsOwner;msg('pmcfgMsg',tr(data.configured?'pmcfgConfigured':'pmcfgUnknown'),data.configured);
}
async function saveMerchantMethods(){
 const ctx=settingsContext();
 if(!merchantMethodsOwner||merchantMethodsRevision===null||merchantMethodsIdentity?.auth!==authGen||merchantMethodsIdentity?.tenant!==tenantId)return;
 const methods=[['pmcfgCod','cod'],['pmcfgVodafone','vodafone_cash'],['pmcfgInstapay','instapay']].filter(([id])=>$(id).checked).map(([,v])=>v);
 $('pmcfgSave').disabled=true;
 const{status,data}=await api(`/api/tenants/${ctx.tenant}/payment-methods`,{method:'PUT',body:JSON.stringify({expectedRevision:merchantMethodsRevision,methods})});
 if(!settingsCurrent(ctx))return;
 if(status!==200){merchantMethodsRevision=null;merchantMethodsOwner=false;for(const id of ['pmcfgCod','pmcfgVodafone','pmcfgInstapay','pmcfgSave'])$(id).disabled=true;msg('pmcfgMsg',data.error||tr('errGeneric'),false);return;}
 await loadMerchantMethods(true);
}
async function loadPayInstructions(isOwner,aud,ctx=settingsContext()) {
  // حالة السلطة تُطبق قبل أي خروج مبكر: متجر بلا بيانات محفوظة بعد لا يجوز
  // أن يُظهر لعضو زر حفظ يبدو فعّالًا (يقع تحت early return بلا تعليمات محفوظة)
  for (const id of ['piVodafone', 'piInstapay', 'piCashNote']) $(id).disabled = !isOwner;
  $('piSave').style.display = isOwner ? '' : 'none';
  const { status, data } = await api(`/api/tenants/${ctx.tenant}/payment-instructions`);
  if(!settingsCurrent(ctx))return;
  if (status !== 200 || !data.instructions) {
    $('piAudit').textContent = isOwner ? '' : tr('piRO');
    return;
  }
  const ins = data.instructions;
  $('piVodafone').value = ins.vodafoneCashNumber || '';
  $('piInstapay').value = ins.instapayAddress || '';
  $('piCashNote').value = ins.cashNote || '';
  for (const id of ['piVodafone', 'piInstapay', 'piCashNote']) $(id).disabled = !isOwner;
  $('piSave').style.display = isOwner ? '' : 'none';
  $('piAudit').textContent = isOwner
    ? (aud.data?.audit?.length ? tr('piAuditLine', { date: new Date(aud.data.audit[aud.data.audit.length - 1].changedAt).toLocaleString(hdRoot.lang === 'ar' ? 'ar-EG' : 'en'), n: aud.data.audit.length }) : '')
    : tr('piRO');
}
// سياسة التأكيد التلقائي (049): نفس سلطة الإعدادات — تعديل مالك فقط، قراءة للعضو
async function loadAutoPolicy(isOwner,ctx=settingsContext()) {
  const { status, data } = await api(`/api/tenants/${ctx.tenant}/auto-confirm-policy`);
  if(!settingsCurrent(ctx))return;
  if (status !== 200 || !data.policy) return;
  const p = data.policy;
  $('acEnabled').checked = !!p.enabled;
  $('acMaxTotal').value = p.maxTotal ?? '';
  $('acCap').value = p.perHourCap ?? '';
  for (const id of ['acEnabled', 'acMaxTotal', 'acCap']) $(id).disabled = !isOwner;
  $('acSave').style.display = isOwner ? '' : 'none';
  $('acMeta').textContent = p.updatedAt
    ? tr('acLast', { date: new Date(p.updatedAt).toLocaleString(hdRoot.lang === 'ar' ? 'ar-EG' : 'en') })
    : tr('acDefault');
  if (!isOwner) { $('acLog').textContent = ''; return; }
  const lg = await api(`/api/tenants/${ctx.tenant}/auto-confirm-log`);
  if(!settingsCurrent(ctx))return;
  if (lg.status !== 200 || !lg.data.log) return;
  $('acLog').innerHTML = lg.data.log.length
    ? `<div class="mut small m6">${tr('acLogH')}</div>` + lg.data.log.slice(0, 10).map((e) =>
        `<div class="mut small">${tr('acLogRow', { id: esc(e.orderId), total: Number(e.total), date: new Date(e.at).toLocaleString(hdRoot.lang === 'ar' ? 'ar-EG' : 'en') })}</div>`).join('')
    : '';
}
async function saveAutoPolicy() {
 const ctx=settingsContext();
  const maxTotal = Number($('acMaxTotal').value), perHourCap = Number($('acCap').value);
  if (!Number.isFinite(maxTotal) || !Number.isInteger(perHourCap))
    return msg('acMsg', tr('acNums'), false);
  const { status, data } = await api(`/api/tenants/${ctx.tenant}/auto-confirm-policy`, { method: 'PUT',
    body: JSON.stringify({ enabled: $('acEnabled').checked, maxTotal, perHourCap }) });
  if(!settingsCurrent(ctx))return;
  msg('acMsg', status === 200 ? tr('policySaved') : (data.error || tr('errGeneric')), status === 200);
  if (status === 200) loadSettings();
}
async function savePayInstructions() {
 const ctx=settingsContext();
  const { status, data } = await api(`/api/tenants/${ctx.tenant}/payment-instructions`, { method: 'PUT', body: JSON.stringify({
    vodafoneCashNumber: $('piVodafone').value.trim() || null,
    instapayAddress: $('piInstapay').value.trim() || null,
    cashNote: $('piCashNote').value.trim() || null }) });
  if(!settingsCurrent(ctx))return;
  msg('piMsg', status === 200 ? tr('piSaved') : (data.error || tr('errGeneric')), status === 200);
  if (status === 200) loadSettings();
}
async function cancelOrderCard(i) {
  const o=lastOrders[i];if(!o)return;const ctx={auth:authGen,tenant:tenantId};
  const detail=await api(`/api/tenants/${tenantId}/orders/${o.id}/details`);
  if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
  if(detail.status!==200||!orderDetailsValid(detail.data.order,o.id))return msg('ordersActionMsg',tr('errGeneric'),false);
  const d=detail.data.order,restores=['confirmed','shipped'].includes(d.status);
  if(!['summary','customer_confirmed','confirmed','shipped'].includes(d.status))return msg('ordersActionMsg',tr('orderCancelFail'),false);
  const question=hdRoot.lang==='ar'?`إلغاء أوردر ${d.customerName}، ${d.productTitle} ×${d.qty}؟ ${restores?'سيزيد المخزون المسجّل مرة واحدة. هذا لا يثبت رجوع الشحنة ولا يرد أي مبلغ.':'لم يُخصم مخزون لهذا الطلب.'}`:`Cancel ${d.customerName}, ${d.productTitle} ×${d.qty}? ${restores?'Recorded stock increases once. This does not prove a physical return or refund any payment.':'No stock was deducted.'}`;
  if(!window.confirm(question))return;
  const {status,data}=await api(`/api/tenants/${tenantId}/orders/${o.id}/${restores?'status':'cancel'}`,{method:'POST',body:JSON.stringify(restores?{status:'canceled'}:{})});
  if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
  msg('ordersActionMsg',status===200?tr('orderCanceled'):(data.error||tr('orderCancelFail')),status===200);
  if(status===200){if(lastSummary?.id===o.id)resetDraft();loadOrders();loadProducts();loadStockAlerts();}
}
async function reviewOrderCard(i){
 if($('manualOrderPanel'))$('manualOrderPanel').open=true;
  const o=lastOrders[i];if(!o)return;const ctx={auth:authGen,tenant:tenantId};
  const{status,data}=await api(`/api/tenants/${tenantId}/orders/${o.id}/details`);
  if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
  if(status!==200||!orderDetailsValid(data.order,o.id)||!['summary','customer_confirmed'].includes(data.order.status))return msg('oMsg',tr('errGeneric'),false);
  const d=data.order;
  // Source-message orders must retain their existing review and consent path.
  if(d.sourceConversationId)return reviseOrderCard(i);
  clearOrderForm();for(const[id,k]of [['oProduct','productId'],['oQty','qty'],['oName','customerName'],['oPhone','phone'],['oGov','governorate'],['oAddress','addressDetails'],['oLandmark','landmark'],['oNotes','notes'],['oPayment','paymentMethod'],['oPayRef','paymentReference']])$(id).value=d[k]??'';
  lastSummary=d;lastSummaryInputs=orderFormInputs();
  $('oSummary').innerHTML=`<div class="card">${renderOrderDetails(d)}<button data-action="confirmOrder">${tr('confirmBtn')}</button></div>`;
  $('oSummary').scrollIntoView({block:'center',behavior:'smooth'});
}

function newOrder() { if($('manualOrderPanel'))$('manualOrderPanel').open=true;clearOrderForm(); msg('oMsg', tr('newOrderReady'), true); }
// تصفير هوية المسودة مع الإبقاء على بيانات النموذج المكتوبة
function resetDraft() {
  lastSummary = null; lastSummaryInputs = null;
  $('oSummary').innerHTML = '';
  orderDraftId = 'd-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
async function discardDraft() {
  if (!lastSummary) return;
  const { status } = await api(`/api/tenants/${tenantId}/orders/${lastSummary.id}/cancel`, { method: 'POST' });
  if (status === 200) { msg('oMsg', tr('draftDiscarded'), true); clearOrderForm(); loadOrders(); }
}
async function confirmOrder(allowUnpaid) {
  if (!lastSummary) return;
  // حارس الملخص القديم باللقطة: يعمل حتى لو تغيّرت الحقول بلا أحداث إدخال
  const cur = orderFormInputs();
  if (lastSummaryInputs && Object.keys(lastSummaryInputs).some((k) => cur[k] !== lastSummaryInputs[k])) {
    lastSummary = null;
    $('oSummary').innerHTML = '';
    return msg('oMsg', tr('staleLong'), false);
  }
  // العنوان إن لم يُدخل عند الإنشاء يُستكمل مع التأكيد (الخادم يشترطه قبل الخصم)
  const addressDetails = $('oAddress').value.trim() || undefined;
  const { status, data } = await api(`/api/tenants/${tenantId}/orders/${lastSummary.id}/confirm`, { method: 'POST', body: JSON.stringify({ expectedTotal: lastSummary.total, termsFingerprint: lastSummary.termsFingerprint, addressDetails, ...(allowUnpaid ? { allowUnpaid: true } : {}) }) });
  if (status === 200) { msg('oMsg', data.already ? tr('confirmAlready') : tr('confirmDone'), true); clearOrderForm(); loadOrders(); loadProducts(); loadStockAlerts(); }
  else if (data.unpaidTransfer) {
    // قاعدة صريحة: «مؤكد» لا يعني «مدفوع» — التجاوز قرار مالك موثّق بنقرة واعية
    msg('oMsg', data.error, false);
    $('oSummary').insertAdjacentHTML('beforeend', `<button class="ghost" data-action="confirmOrderUnpaid">${tr('confirmUnpaidBtn')}</button>`);
  }
  else msg('oMsg', (data.needsAddress ? tr('needsAddress') : '') + (data.draftClosed ? data.error + tr('draftClosedSuffix') : (data.error || tr('errGeneric'))), false);
}

const PAYM = { cod: 'payCod', vodafone_cash: 'payVfc', instapay: 'payIp' };
const PAYS = { unpaid: 'paysUnpaid', awaiting_verification: 'paysAwaiting', verified: 'paysVerified', rejected: 'paysRejected' };
async function verifyPayment(id, action) {
  const { status, data } = await api(`/api/tenants/${tenantId}/orders/${id}/payment`, { method: 'POST', body: JSON.stringify({ action }) });
  // تغيير حالة الدفع يغيّر بصمة الشروط: ملخص معروض لهذا الأوردر يصبح قديمًا —
  // يُبطل بوضوح ويُطلب ملخص جديد، بلا تأكيد صامت ولا فشل تأكيد مربك
  const staleSummary = status === 200 && lastSummary && lastSummary.id === id;
  // الإبطال يمسح عرض الملخص فقط ويبقي هوية المسودة: إعادة الحساب تحدّث الأوردر
  // نفسه (الموثَّق دفعه) ولا تفتح مسودة جديدة غير موثّقة
  if (staleSummary) { lastSummary = null; lastSummaryInputs = null; $('oSummary').innerHTML = ''; }
  msg('oMsg', status === 200
    ? tr(action === 'verify' ? 'payMarkedPaid' : 'payMarkedRejected') + (staleSummary ? tr('payStaleSuffix') : '')
    : (data.error || tr('errGeneric')), status === 200);
  loadOrders();
}

const OSTATUS = { summary: 'ostSummary', customer_confirmed: 'ostCustomerConfirmed', confirmed: 'ostConfirmed', shipped: 'ostShipped', delivered: 'ostDelivered', canceled: 'ostCanceled' };
let lastOrders = [],ordersNextCursor=null,ordersAsOf=null,ordersLoadGeneration=0;
function orderCard(o,i){
 const ar=hdRoot.lang==='ar',pending=['summary','customer_confirmed'].includes(o.status),cancelable=['summary','customer_confirmed','confirmed','shipped'].includes(o.status);
 const button=(action,label)=>`<button class="ghost" data-action="${action}" data-idx="${i}">${label}</button>`;
 const date=new Date(o.createdAt).toLocaleDateString(ar?'ar-EG':'en-GB',{timeZone:'Africa/Cairo'});
 return `<article class="orderCompact"><div class="orderGrid"><div class="orderCustomer"><bdi>${esc(o.customerName)}</bdi>${o.paymentStatus==='awaiting_verification'?`<small class="paymentWarning">${ar?'تحويل غير متحقق':'Transfer unverified'}</small>`:''}</div><div class="orderPhone"><small dir="ltr">${esc(o.phone||'—')}</small></div><div class="orderAddress"><bdi>${esc(o.governorate||'')} · ${esc(o.addressDetails||tr('noAddr'))}</bdi></div><time class="orderDate">${esc(date)}</time><div class="orderProduct"><bdi>${esc(o.productTitle??tr('orderTitleUnrecorded'))}</bdi> ×${Number(o.qty)}</div><b class="orderTotal">${Number(o.total)} ${ar?'ج':'EGP'}</b><span class="pill orderStatus">${OSTATUS[o.status]?tr(OSTATUS[o.status]):esc(o.status)}</span><div class="orderActions">${pending?button('compactConfirmOrder',ar?'تأكيد':'Confirm'):''}${cancelable?button('cancelOrderCard',ar?'إلغاء':'Cancel'):''}${button('toggleOrderDetails',ar?'تفاصيل':'Details')}</div></div><div class="odDetails" id="odx${i}"></div></article>`;
}
async function compactConfirmOrder(i){
 const o=lastOrders[i];if(!o)return;const ctx={auth:authGen,tenant:tenantId};
 const detail=await api(`/api/tenants/${ctx.tenant}/orders/${o.id}/details`);if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
 if(detail.status!==200||!orderDetailsValid(detail.data.order,o.id))return msg('ordersActionMsg',detail.data.error||tr('errGeneric'),false);
 const d=detail.data.order;if(!['summary','customer_confirmed'].includes(d.status))return msg('ordersActionMsg','حالة الأوردر اتغيرت، أعد تحميل القائمة.',false);
 const ar=hdRoot.lang==='ar',question=ar?`تأكيد أوردر ${d.customerName}، ${d.productTitle} ×${d.qty}؟\nالهاتف: ${d.phone}\nالعنوان: ${d.governorate}، ${d.addressDetails||'غير مكتمل'}\nالإجمالي المسجل: ${d.total}ج\nسيخصم المخزون مرة واحدة. التأكيد لا يعني دفعًا أو إرسالًا خارجيًا، ولا يثبت موافقة عميل مستقل على إدخال يدوي.`:`Confirm ${d.customerName}, ${d.productTitle} x${d.qty}?\n${d.phone}\n${d.governorate}, ${d.addressDetails||'Address missing'}\nRecorded total EGP ${d.total}. Stock is deducted once. Not payment, external sending or independent shopper consent.`;
 if(!window.confirm(question))return;
 const res=await api(`/api/tenants/${ctx.tenant}/orders/${d.id}/confirm`,{method:'POST',body:JSON.stringify({expectedTotal:d.total,termsFingerprint:d.termsFingerprint})});if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
 msg('ordersActionMsg',res.status===200?tr('confirmDone'):(res.data.error||tr('errGeneric')),res.status===200);if(res.status===200){loadOrders();loadProducts();loadStockAlerts();}
}

// تفاصيل الأوردر الكاملة (060): قراءة من الخادم عند الطلب، بتحقق صارم من الشكل —
// أي استجابة ناقصة أو غير مطابقة تمسح المحتوى وتفشل مغلقة، فلا يُبنى قرار شحن أو تحصيل على بيانات غير متحققة.
function orderDetailsValid(d, expectedId) {
  const strOrNull = (v) => v === null || typeof v === 'string';
  return d && typeof d === 'object' && !Array.isArray(d)
    && typeof d.id === 'string' && d.id === expectedId
    && strOrNull(d.productTitle) && typeof d.productId === 'string'
    && Number.isFinite(d.qty) && Number.isFinite(d.unitPrice) && Number.isFinite(d.shipping) && Number.isFinite(d.total)
    && typeof d.status === 'string' && typeof d.createdAt === 'string' && Number.isFinite(Date.parse(d.createdAt))
    && strOrNull(d.summaryAt) && strOrNull(d.customerConfirmedAt)
    && typeof d.customerName === 'string' && typeof d.phone === 'string' && typeof d.governorate === 'string'
    && strOrNull(d.addressDetails) && strOrNull(d.landmark) && strOrNull(d.notes)
    && typeof d.paymentMethod === 'string' && typeof d.paymentStatus === 'string'
    && strOrNull(d.paymentReference) && strOrNull(d.paymentVerifiedAt)
    && strOrNull(d.unpaidOverrideBy) && strOrNull(d.unpaidOverrideAt)
    && strOrNull(d.termsFingerprint) && strOrNull(d.sourceChannelId)
    && strOrNull(d.sourceConversationId) && strOrNull(d.sourceQuoteId) && strOrNull(d.shopperHandle);
}
function renderOrderDetails(d) {
  const loc = hdRoot.lang === 'en' ? 'en-GB' : 'ar-EG';
  const dt = (v) => (v ? new Date(v).toLocaleString(loc) : null);
  const payM = PAYM[d.paymentMethod] ? tr(PAYM[d.paymentMethod]) : esc(d.paymentMethod || '');
  const payS = PAYS[d.paymentStatus] ? tr(PAYS[d.paymentStatus]) : esc(d.paymentStatus || '');
  let consent;
  if (d.status === 'summary') consent = tr('odConsentSummary');
  else if (d.status === 'customer_confirmed') consent = dt(d.customerConfirmedAt) ? tr('odConsentAt', { dt: dt(d.customerConfirmedAt) }) : tr('odConsentNoDt');
  else if (d.status === 'canceled') consent = dt(d.customerConfirmedAt) ? tr('odConsentCanceledAt', { dt: dt(d.customerConfirmedAt) }) : tr('odConsentCanceledNo');
  else consent = dt(d.customerConfirmedAt) ? tr('odConsentRecorded', { dt: dt(d.customerConfirmedAt) }) : tr('odConsentMissing');
  const prov = [d.sourceChannelId ? tr('odProvChannel') : tr('odProvManual')];
  if (d.sourceConversationId) prov.push(tr('odProvConv'));
  if (d.sourceQuoteId) prov.push(tr('odProvQuote'));
  if (d.shopperHandle) prov.push(tr('odProvHandle', { h: esc(d.shopperHandle) }));
  const ref = d.paymentStatus === 'awaiting_verification' && d.paymentReference
    ? `<div class="mut small">${tr('odPayRef', { ref: esc(d.paymentReference) })}</div>` : '';
  const verifiedLine = dt(d.paymentVerifiedAt) ? `<div class="mut small">${tr('odPayVerifiedAt', { dt: dt(d.paymentVerifiedAt) })}</div>` : '';
  const overrideLine = dt(d.unpaidOverrideAt) ? `<div class="msg err">${tr('odOverride', { dt: dt(d.unpaidOverrideAt) })}</div>` : '';
  const st = OSTATUS[d.status] ? tr(OSTATUS[d.status]) : esc(d.status);
  return `<h4>${tr('odTitle')}</h4>
    <span class="odK">${tr('odProduct')}</span><span class="odV"><b>${esc(d.productTitle ?? tr('orderTitleUnrecorded'))} ×${Number(d.qty)}</b></span>
    <span class="odK">${tr('odUnitQty')}</span><span class="odV">${Number(d.unitPrice)} × ${Number(d.qty)}</span>
    <span class="odK">${tr('odShipping', { gov: esc(d.governorate) })}</span><span class="odV">${tr('amountEGP', { n: Number(d.shipping) })}</span>
    <span class="odK">${tr('odTotalRecorded')}</span><span class="odV"><b>${tr('amountEGP', { n: Number(d.total) })}</b></span>
    <span class="odK">${tr('odCustomer')}</span><span class="odV">${esc(d.customerName)} · ${esc(d.phone)} · ${esc(d.governorate)}</span>
    <span class="odK">${tr('odAddress')}</span><span class="odV">${d.addressDetails ? esc(d.addressDetails) + (d.landmark ? ' — ' + esc(d.landmark) : '') : tr('odNoAddress')}</span>
    ${d.notes ? `<span class="odK">${tr('odNotes')}</span><span class="odV">${esc(d.notes)}</span>` : ''}
    <span class="odK">${tr('odConsent')}</span><span class="odV">${consent}</span>
    <span class="odK">${tr('odPayment')}</span><span class="odV">${payM} · ${payS}</span>${ref}${verifiedLine}${overrideLine}
    <span class="odK">${tr('odSource')}</span><span class="odV">${prov.join(' · ')}</span>
    <div class="odMeta">${tr('odMetaCreated', { dt: dt(d.createdAt) || '—' })}${dt(d.summaryAt) ? tr('odMetaSummary', { dt: dt(d.summaryAt) }) : ''}${tr('odMetaStatus', { s: st })}</div>
    <div class="odMeta">${tr('odMetaId', { id: esc(d.id) })}${d.termsFingerprint ? tr('odMetaTerms', { fp: esc(d.termsFingerprint.slice(0, 12)) }) : ''}</div>
    <div class="odMeta">${tr('odLocalNote')}</div>`;
}
let odOpen = null;
const COD_STEPS=[['phone','اتأكدت إن العميل هو اللي طلب (مكالمة أو رسالة)','Customer confirmed they placed the order'],['address','العنوان والمحافظة صح','Address and governorate are correct'],['price','السعر والشحن والإجمالي متفق عليهم','Price, shipping and total agreed'],['time','ميعاد الاستلام مناسب للعميل','Delivery time suits the customer']];
async function renderCodCheck(el,orderId){const ctx={auth:authGen,tenant:tenantId},en=hdRoot.lang==='en';
 const r=await api(`/api/tenants/${ctx.tenant}/orders/${orderId}/cod-check`);if(ctx.auth!==authGen||ctx.tenant!==tenantId||!el.isConnected||el.dataset.open!=='1'||r.status!==200)return;
 if(el.querySelector('.codWrap'))return;const cur={...r.data.codCheck};
 const w=document.createElement('div');w.className='codWrap';const h=document.createElement('p');h.className='mut small';h.textContent=en?'COD confirmation checklist (a reminder for you, it does not confirm the order or message the customer):':'قايمة تأكيد الدفع عند الاستلام (تذكير ليك، مش بتأكد الأوردر ولا بتبعت للعميل):';w.appendChild(h);
 const st=document.createElement('p');st.className='small';const upd=()=>{const done=COD_STEPS.filter(x=>cur[x[0]]).length;st.textContent=done===4?(en?'Ready: all 4 checks done.':'جاهز: الأربع خطوات تمت.'):(en?`${done} of 4 checks done.`:`${done} من 4 خطوات تمت.`);};
 const save=async(box,key)=>{const next={};w.querySelectorAll('input[data-k]').forEach(i=>{next[i.dataset.k]=i.checked});const d=await api(`/api/tenants/${ctx.tenant}/orders/${orderId}/cod-check`,{method:'POST',body:JSON.stringify(next)});if(d.status===200){w.querySelectorAll('input[data-k]').forEach(i=>{cur[i.dataset.k]=i.checked});upd();}else{box.checked=!box.checked;st.textContent=d.data.error||tr('errGeneric');}};
 for(const [k,ar,e] of COD_STEPS){const l=document.createElement('label');l.className='row small codRow';const c=document.createElement('input');c.type='checkbox';c.dataset.k=k;c.checked=!!cur[k];c.addEventListener('change',()=>save(c,k));const t=document.createElement('span');t.textContent=en?e:ar;l.append(c,t);w.appendChild(l);}
 upd();w.appendChild(st);el.appendChild(w);
}
async function toggleOrderDetails(i) {
  const o = lastOrders[i], el = $('odx' + i);
  if (!o || !el) return;
  if (el.dataset.open === '1') { el.innerHTML = ''; el.dataset.open = '0'; odOpen = null; return; }
  el.dataset.open = '1';
  odOpen = o.id;
  el.textContent = tr('odLoading');
  const ctx={auth:authGen,tenant:tenantId};const { status, data } = await api(`/api/tenants/${ctx.tenant}/orders/${o.id}/details`);
  if (el.dataset.open !== '1'||!el.isConnected||ctx.auth!==authGen||ctx.tenant!==tenantId) return;
  if (status !== 200 || !orderDetailsValid(data && data.order, o.id)) {
    el.dataset.open = '0';
    el.innerHTML = `<p class="msg err">${tr('odFetchErr')}</p>`;
    return;
  }
  const d=data.order;el.innerHTML = renderOrderDetails(d)+`<div class="row wrap">${['summary','customer_confirmed'].includes(d.status)?`<button class="ghost" data-action="reviewOrderCard" data-idx="${i}">${hdRoot.lang==='ar'?'مراجعة الملخص / تعديل التفاصيل':'Review summary / edit details'}</button>`:''}${d.sourceConversationId&&['summary','customer_confirmed'].includes(d.status)?`<button class="ghost" data-action="reviseOrderCard" data-idx="${i}">${hdRoot.lang==='ar'?'راجع رسائل العميل / عدّل الملخص':'Review customer messages / revise summary'}</button>`:''}${d.paymentStatus==='awaiting_verification'?`<button class="ghost" data-action="verifyPayment" data-idx="${i}" data-act="verify">${hdRoot.lang==='ar'?'وصل المبلغ، بعد مراجعة حسابك':'Payment received, after checking your account'}</button><button class="ghost" data-action="verifyPayment" data-idx="${i}" data-act="reject">${hdRoot.lang==='ar'?'لم يصل المبلغ':'Payment not received'}</button>`:''}</div>`;renderCodCheck(el,o.id).catch(()=>{});
}
async function loadOrders(more=false) {
  const generation=++ordersLoadGeneration,auth=authGen,tenant=tenantId,cursor=more?ordersNextCursor:null;if(more&&!cursor)return;
  const button=$('orderMore');if(button)button.disabled=true;if(!more){lastOrders=[];ordersNextCursor=null;renderOrders();renderOvOrders();}
  try{const {status,data}=await api(`/api/tenants/${tenantId}/orders${cursor?'?cursor='+encodeURIComponent(cursor):''}`);if(generation!==ordersLoadGeneration||auth!==authGen||tenant!==tenantId)return;
    if(status!==200){if($('orderScope'))$('orderScope').textContent=data.error||tr('errGeneric');return;}
    const incoming=data.orders||[];lastOrders=more?[...lastOrders,...incoming.filter(x=>!lastOrders.some(o=>o.id===x.id))]:incoming;ordersNextCursor=data.nextCursor||null;ordersAsOf=data.asOf||null;renderOvOrders();renderOrders();
  }finally{if(generation===ordersLoadGeneration&&button)button.disabled=false;}
}
function renderOrders() {
  if($('orderMore'))$('orderMore').hidden=!ordersNextCursor;if($('orderScope'))$('orderScope').textContent=tr('orderLoadedScope',{n:lastOrders.length})+(ordersAsOf?' · '+new Date(ordersAsOf).toLocaleString(dtLocale()):'');
  $('orderList').innerHTML = lastOrders.map(orderCard).join('') || `<p class="mut">${tr('noOrders')}</p>`;
  const odIdx = odOpen != null ? lastOrders.findIndex((x) => x.id === odOpen) : -1;
  if (odIdx >= 0 && $('odx' + odIdx) && $('odx' + odIdx).dataset.open !== '1') toggleOrderDetails(odIdx);
  renderNeedYou();
}
function renderNeedYou() {
  const el = $('needYouList'); if (!el) return;
  const items = [];
  const unread = lastAlertsData ? Number(lastAlertsData.unread || 0) : 0;
  if (unread > 0) items.push(`<button class="ghost needYouItem" data-action="showView" data-view="products">${tr('needYouStock', { n: unread })}</button>`);
  const awaiting = lastOrders.filter((o) => o.paymentStatus === 'awaiting_verification').length;
  if (awaiting > 0) items.push(`<button class="ghost needYouItem" data-action="showView" data-view="orders">${tr('needYouPay', { n: awaiting })}</button>`);
  el.innerHTML = items.join('') || `<p class="mut">${tr('needYouEmpty')}</p>`;
}

function orderRow(o) {
  return `<div class="row m6c"><span><bdi>${esc(o.productTitle ?? tr('orderTitleUnrecorded'))}</bdi> ×${Number(o.qty)}</span><span class="mut">${tr('amountEGP', { n: Number(o.total ?? 0) })} · <bdi>${esc(o.customerName)}</bdi></span><span class="pill">${OSTATUS[o.status] ? tr(OSTATUS[o.status]) : esc(o.status)}</span></div>`;
}
// تنسيق النظرة العامة (الجولة 88): شرائح فترة حقيقية على البيانات المحمّلة + مبيعات مسجلة + رسم يومي.
// كل الأرقام من بيانات مسجلة فعلًا؛ الرسم يقرأ آخر الأوردرات المحمّلة ويُعلن حدّه، بلا أرقام وهمية.
let ovPeriod = 'week';
const OV_PERIOD_MS = { day: 864e5, week: 7 * 864e5, month: 30 * 864e5, all: null };
function ovCutoff() { const ms = OV_PERIOD_MS[ovPeriod]; return ms == null ? null : Date.now() - ms; }
function ovFilteredOrders() { const c = ovCutoff(); return c == null ? lastOrders : lastOrders.filter((o) => new Date(o.createdAt).getTime() >= c); }
function setOvPeriod(p) {
  if (!OV_PERIOD_MS.hasOwnProperty(p)) return;
  ovPeriod = p;
  document.querySelectorAll('.ovPeriod').forEach((b) => b.classList.toggle('on', b.dataset.period === p));
  renderOvStats();
}
function renderOvStats() {
  if (!$('ovOrders')) return;
  const ord = ovFilteredOrders();
  const live = ord.filter((o) => o.status !== 'canceled');
  $('ovSales').textContent = tr('amountEGP', { n: live.reduce((a, o) => a + Number(o.total || 0), 0) });
  $('ovOrders').textContent = String(ord.length);
  if ($('ovConvs')) {
    const c = ovCutoff();
    const n = c == null ? lastConvRows.length
      : lastConvRows.filter((cv) => cv.lastActivityAt && new Date(cv.lastActivityAt).getTime() >= c).length;
    $('ovConvs').textContent = String(n);
  }
  renderOvChart();
}
function renderOvChart() {
  const el = $('ovChart'); if (!el) return;
  const days = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push({ t: d.getTime(), v: 0 }); }
  for (const o of lastOrders) {
    if (o.status === 'canceled') continue;
    const t = new Date(o.createdAt); t.setHours(0, 0, 0, 0);
    const slot = days.find((d) => d.t === t.getTime());
    if (slot) slot.v += Number(o.total || 0);
  }
  const max = Math.max(...days.map((d) => d.v));
  if (!max) { el.innerHTML = `<p class="mut">${tr('chartEmpty')}</p>`; return; }
  // بدون style مضمّن في HTML — CSP يمنعه؛ الارتفاع يُضبط عبر CSSOM.
  el.textContent = '';
  for (const d of days) {
    const h = Math.max(d.v ? 6 : 2, Math.round((d.v / max) * 120));
    const lbl = new Date(d.t).toLocaleDateString(dtLocale(), { day: 'numeric', month: 'numeric' });
    const bar = document.createElement('div'); bar.className = 'ovBar'; bar.title = lbl + ': ' + tr('amountEGP', { n: d.v });
    const fill = document.createElement('div'); fill.className = 'ovBarFill'; fill.style.height = h + 'px';
    const cap = document.createElement('span'); cap.textContent = lbl;
    bar.append(fill, cap); el.appendChild(bar);
  }
}

// تحليل سريع (جولة 2): كله محسوب محليًا من lastOrders، رسوم SVG بلا مكتبات وبلا style مضمّن (CSP).
const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs, parent) { const e = document.createElementNS(SVGNS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
function insMixSvg(counts, total) {
  const W = 300, H = 26, svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'insSvg', role: 'img', 'aria-label': tr('insMix') });
  let x = 0;
  for (const [st, n] of counts) { const w = (n / total) * W; const r = svgEl('rect', { x: x.toFixed(2), y: 0, width: Math.max(w, 1).toFixed(2), height: H, class: 'insSt insSt-' + st }, svg); svgEl('title', {}, r).textContent = (OSTATUS[st] ? tr(OSTATUS[st]) : st) + ': ' + n; x += w; }
  return svg;
}
function insTopSvg(rows) {
  const W = 300, RH = 24, svg = svgEl('svg', { viewBox: `0 0 ${W} ${rows.length * RH}`, class: 'insSvg', role: 'img', 'aria-label': tr('insTop') });
  const max = Math.max(...rows.map((r) => r.v));
  rows.forEach((r, i) => { const w = Math.max(3, (r.v / max) * (W - 4)); const rc = svgEl('rect', { x: 0, y: i * RH + 3, width: w.toFixed(2), height: RH - 8, rx: 4, class: 'insBar' }, svg); svgEl('title', {}, rc).textContent = r.name + ': ' + tr('amountEGP', { n: r.v }); });
  return svg;
}

function insDonutSvg(counts, total) {
  const r = 40, C = 2 * Math.PI * r, svg = svgEl('svg', { viewBox: '0 0 100 100', class: 'insDonut', role: 'img', 'aria-label': tr('insMix') });
  svgEl('circle', { cx: 50, cy: 50, r, fill: 'none', 'stroke-width': 16, class: 'insDonutBg' }, svg);
  let off = 0;
  for (const [st, n] of counts) { const len = (n / total) * C; const c = svgEl('circle', { cx: 50, cy: 50, r, fill: 'none', 'stroke-width': 16, class: 'insStk insSt-' + st, 'stroke-dasharray': len.toFixed(2) + ' ' + (C - len).toFixed(2), 'stroke-dashoffset': (-off).toFixed(2), transform: 'rotate(-90 50 50)' }, svg); svgEl('title', {}, c).textContent = (OSTATUS[st] ? tr(OSTATUS[st]) : st) + ': ' + n; off += len; }
  const t = svgEl('text', { x: 50, y: 55, 'text-anchor': 'middle', class: 'insDonutNum' }, svg); t.textContent = String(total);
  return svg;
}
function insWeekdayBlock(orders) {
  const names = tr('insWd').split('|'), cnt = [0, 0, 0, 0, 0, 0, 0], grid = Array.from({ length: 7 }, () => [0, 0, 0, 0, 0, 0]);
  for (const o of orders) { const d = new Date(o.createdAt); cnt[d.getDay()]++; grid[d.getDay()][Math.floor(d.getHours() / 4)]++; }
  const wrap = document.createElement('div'); wrap.className = 'insBlock';
  const h = document.createElement('h3'); h.textContent = tr('insWeek'); wrap.appendChild(h);
  const W = 300, H = 90, bw = W / 7, max = Math.max(1, ...cnt), svg = svgEl('svg', { viewBox: `0 0 ${W} ${H + 18}`, class: 'insSvg', role: 'img', 'aria-label': tr('insWeek') }, wrap);
  cnt.forEach((n, i) => { const bh = (n / max) * H; const r = svgEl('rect', { x: (i * bw + bw * 0.18).toFixed(1), y: (H - bh).toFixed(1), width: (bw * 0.64).toFixed(1), height: Math.max(n ? 2 : 0, bh).toFixed(1), rx: 3, class: 'insBar' }, svg); svgEl('title', {}, r).textContent = names[i] + ': ' + n; const tx = svgEl('text', { x: (i * bw + bw / 2).toFixed(1), y: H + 13, 'text-anchor': 'middle', class: 'insAxis' }, svg); tx.textContent = names[i]; });
  const hm = document.createElement('div'); hm.className = 'insHeat insLabeled'; const gmax = Math.max(1, ...grid.flat());
  const h2 = document.createElement('h3'); h2.textContent = tr('insHeat'); wrap.appendChild(h2);
  const corner = document.createElement('i'); corner.className = 'insHeatLbl'; hm.appendChild(corner);
  for (let j = 0; j < 6; j++) { const hc = document.createElement('i'); hc.className = 'insHeatLbl'; hc.textContent = String(j * 4); hm.appendChild(hc); }
  grid.forEach((row, i) => { const dl = document.createElement('i'); dl.className = 'insHeatLbl insRowLbl'; dl.textContent = names[i]; hm.appendChild(dl); row.forEach((n, j) => { const c = document.createElement('i'); c.className = 'insCell lv' + (n ? Math.min(5, Math.ceil((n / gmax) * 5)) : 0); c.title = names[i] + ' ' + (j * 4) + '-' + (j * 4 + 4) + ': ' + n; hm.appendChild(c); }); });
  wrap.appendChild(hm);
  return wrap;
}
function renderOvInsights() {
  const el = $('ovInsights'); if (!el) return;
  el.textContent = '';
  const ord = lastOrders;
  if (!ord.length) { const p = document.createElement('p'); p.className = 'mut'; p.textContent = tr('insEmpty'); el.appendChild(p); return; }
  const live = ord.filter((o) => o.status !== 'canceled');
  const sales = live.reduce((a, o) => a + Number(o.total || 0), 0);
  const aov = live.length ? Math.round(sales / live.length) : 0;
  const cut = Date.now() - 7 * 864e5;
  const wk = live.filter((o) => new Date(o.createdAt).getTime() >= cut).reduce((a, o) => a + Number(o.total || 0), 0);
  const canceledPct = Math.round((ord.length - live.length) / ord.length * 100);
  const stat = (label, val) => { const d = document.createElement('div'); d.className = 'insStat'; const b = document.createElement('b'); b.textContent = val; const s = document.createElement('span'); s.textContent = label; d.append(b, s); return d; };
  const stats = document.createElement('div'); stats.className = 'insStats';
  stats.append(stat(tr('insAov'), tr('amountEGP', { n: aov })), stat(tr('insCancel'), canceledPct + '%'), stat(tr('insLast7'), tr('amountEGP', { n: wk })));
  el.appendChild(stats);
  const cnt = {}; for (const o of ord) cnt[o.status] = (cnt[o.status] || 0) + 1;
  const mix = document.createElement('div'); mix.className = 'insBlock';
  const h1 = document.createElement('h3'); h1.textContent = tr('insMix'); mix.appendChild(h1); mix.appendChild(insDonutSvg(Object.entries(cnt), ord.length));
  const lg = document.createElement('div'); lg.className = 'insLegend';
  for (const [st, n] of Object.entries(cnt)) { const sp = document.createElement('span'); const dot = document.createElement('i'); dot.className = 'insDot insSt-' + st; sp.append(dot, document.createTextNode(' ' + (OSTATUS[st] ? tr(OSTATUS[st]) : st) + ' ' + n)); lg.appendChild(sp); }
  mix.appendChild(lg); el.appendChild(mix);
  el.appendChild(insWeekdayBlock(live));
  const byP = new Map(); for (const o of live) { const k = o.productTitle ?? tr('orderTitleUnrecorded'); byP.set(k, (byP.get(k) || 0) + Number(o.total || 0)); }
  const top = [...byP].map(([name, v]) => ({ name, v })).filter((r) => r.v > 0).sort((a, b) => b.v - a.v).slice(0, 5);
  if (top.length) {
    const tb = document.createElement('div'); tb.className = 'insBlock';
    const h2 = document.createElement('h3'); h2.textContent = tr('insTop'); tb.appendChild(h2); tb.appendChild(insTopSvg(top));
    const ul = document.createElement('div'); ul.className = 'insLegend col';
    for (const r of top) { const sp = document.createElement('span'); const bd = document.createElement('bdi'); bd.textContent = r.name; sp.append(bd, document.createTextNode(' · ' + tr('amountEGP', { n: r.v }))); ul.appendChild(sp); }
    tb.appendChild(ul); el.appendChild(tb);
  }
}
function renderOvOrders() {
  renderOvInsights();
  if (!$('ovOrders')) return;
  renderOvStats();
  $('ovOrdersList').innerHTML = lastOrders.slice(0, 5).map(orderRow).join('') || `<p class="mut">${tr('noOrdersOv')}</p>`;
}

let simCount = 0, openConv = null;
async function simulateInbound() {
  simCount += 1;
  const samples = ['الهودي بكام؟', 'عندكم شحن للإسكندرية؟', 'هودي شتوي متوفر؟'];
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/simulate`, { method: 'POST', body: JSON.stringify({
    customerName: 'عميل محاكى ' + simCount, body: samples[simCount % samples.length], eventId: 'sim-' + Date.now() + '-' + simCount }) });
  if (status === 201) { msg('inMsg', tr('simArrived'), true); loadConversations(); }
  else msg('inMsg', data.error || tr('errGeneric'), false);
}
let lastConvs = [], lastConvRows = [],convNextCursor=null,convAsOf=null,convLoadGeneration=0;
function conversationSourceLabel(channel) {
  const known = { 'simulated-facebook': ['facebook','f','cmChanFb'], 'simulated-instagram': ['instagram','◎','cmChanIg'], 'simulated-messenger':['facebook','f','homeSimMessenger'], 'simulated-whatsapp':['whatsapp','☎','homeSimWhatsapp'] };
  if (known[channel]) { const [platform,mark,label]=known[channel]; return `<span class="pill sourceBadge"><span class="sourceMark ${platform}" aria-hidden="true">${mark}</span>${esc(tr(label))}</span>`; }
  const label = channel === 'webhook' ? tr('homeWebhookSource') : tr('homeLocalSource');
  return `<span class="pill sourceBadge">${esc(label)}</span>`;
}
let inboxFilter='open',inboxSearch='';
function convRow(c, ci) {
  return `<div class="row m6p conversationCard ${c.id===openConv?'selectedConversation':''}" data-action="openConversation" data-idx="${ci}"><span><bdi>${esc(c.customerName)}</bdi> ${conversationSourceLabel(c.channel)}</span><span class="mut"><bdi>${esc(c.lastMessage)}</bdi>${c.internalNoteCount?` <small>(${hdRoot.lang==='en'?'Internal notes':'ملاحظات داخلية'}: ${Number(c.internalNoteCount)})</small>`:''}</span></div>`;
}
// تعليمات نبيه (054/055): التاجر يحرّر طبقته فقط؛ الافتراضي المنصّي وحدود الأمان للعرض.
// سلطة التحرير = قسم الإعدادات (مالك أو عضو بقسم settings): GET وPUT يمرّان بنفس فحص
// access('settings') في repo، فنجاح القراءة هو إثبات التخويل — لا استقصاء من مسار مالك فقط (مراجعة 38).
let assistantPromptGeneration=0,nabihPromptPending=null;
async function loadAssistant() {
  loadAiModules();
  // Skip this prompt read, not a queued refresh: finishing a save must not erase newer edits.
  if(nabihPromptPending)return;
  const ctx={auth:authGen,tenant:tenantId,generation:++assistantPromptGeneration};
  $('npMerchant').disabled = true; $('npSave').style.display = 'none';
  const { status, data } = await api(`/api/tenants/${ctx.tenant}/prompts`);
  if(ctx.auth!==authGen||ctx.tenant!==tenantId||ctx.generation!==assistantPromptGeneration)return;
  if (status !== 200) {
    $('npMerchant').value = ''; $('npMerchant').disabled = true; $('npSave').style.display = 'none';
    $('npPlatform').textContent = ''; $('npBoundary').textContent = ''; $('npMeta').textContent = '';
    msg('npMsg', status === 403 ? tr('npForbidden') : (data.error || tr('npLoadErr')), false);
    return;
  }
  $('npMerchant').value = data.merchantInstruction || '';
  $('npMerchant').disabled = false;
  $('npSave').style.display = '';
  $('npMeta').textContent = data.isDefault ? tr('npDefault') : tr('npLastSave', { ts: new Date(data.updatedAt).toLocaleString(dtLocale()) });
  $('npPlatform').textContent = (data.platformIsDefault ? tr('npPlatformDefault') : '') + (data.platformPrompt || '');
  $('npBoundary').textContent = data.safetyBoundary || '';
}
const AI_MODULE_LABELS={products:['عرض المنتجات','Product presentation'],store:['معلومات المتجر','Store information'],shipping:['الشحن','Shipping'],upsell:['البيع الإضافي','Upselling'],voice:['دور نبيه ونبرة الكلام','Nabih role and tone'],sales:['خطوات البيع','Sales steps'],payment:['شرح الدفع','Payment explanation'],escalation:['التصعيد لفريقك','Escalation'],faq:['الأسئلة الشائعة','FAQ'],studio_analysis:['فهم المنتج','Product understanding'],studio_voice:['نصوص وفويس','Voice scripts'],studio_ugc:['سيناريو تصوير UGC','UGC shooting script'],studio_image:['نصوص وبرومبت الصور','Image copy and prompt']};
const AI_MODULE_HINTS={products:'تفضيلات شرح الخامات والمقاسات. السعر والمخزون من الكتالوج، مش من النص ده.',store:'وصف المتجر وطريقة تقديمه للعميل.',shipping:'طريقة شرح مناطق وسياسة الشحن. أي رسوم أو موعد غير مسجل يحتاج مراجعتك.',upsell:'طريقة اقتراح منتج إضافي، من غير إضافة مشتريات من غير موافقة العميل.',voice:'مثال: اتكلم مصري طبيعي، مختصر وودود. اسأل سؤال واحد واضح في كل مرة.',sales:'ترتيب الأسئلة وجمع البيانات. ملخص الطلب والموافقة الجديدة عليه لا يمكن تخطيهم.',payment:'طريقة شرح وسائل الدفع المسجلة، من غير تغيير حسابات الاستلام أو تأكيد دفع غير موثق.',escalation:'الحالات اللي تحتاج تدخل بشري، زي الشكاوى أو التفاصيل غير المؤكدة.',faq:'أسئلة وإجابات شائعة عن المتجر. لا تضع كلمات مرور أو مفاتيح هنا.'};
let aiModuleLoad=0;
function aiModuleSummary(t,en){t=String(t||'').replace(/\s+/g,' ').trim();if(!t)return en?'Not customized':'بدون تخصيص';return (en?'Customized: ':'مخصص: ')+(t.length>48?t.slice(0,48)+'…':t);}
async function loadAiModules(){
 const panel=$('aiModulesPanel');if(!panel)return;const gen=++aiModuleLoad,auth=authGen,tenant=tenantId,en=hdRoot.lang==='en';document.querySelector('#shippingDialog')?.remove();shippingConfig=null;panel.replaceChildren();
 const res=await api(`/api/tenants/${tenant}/ai-modules`);if(gen!==aiModuleLoad||auth!==authGen||tenant!==tenantId)return;
 if(res.status!==200||!Array.isArray(res.data.modules)){panel.textContent=res.status===403?tr('npForbidden'):tr('npLoadErr');return;}
 panel.innerHTML=`<div class="nabihModuleHeader"><button type="button" class="nabihInteractive" data-action="animateNabih" aria-label="${en?'Say hello to Nabih':'سلّم على نبيه'}"><img src="/brand/nabih-mascot.png" alt=""></button><div><h2>${en?'Meet Nabih':'نبيه، مساعد متجرك'}</h2><p class="mut">${en?'Separate knowledge and tone settings. Local demo drafts only, no live AI or automatic sending.':'ظبط معرفة ونبرة كل جزء لوحده. حاليًا مسودات تجريبية محلية، من غير ذكاء اصطناعي حي أو إرسال تلقائي.'}</p></div></div><p id="nabihGreeting" class="mut" role="status"></p><h3>${en?'Sales assistant':'مساعد البيع'}</h3><div class="aiModuleGrid" data-module-group="sales"></div><h3>${en?'Studio stages':'مراحل الاستوديو'}</h3><p class="mut">${en?'Preparation only. These four prompts are saved separately. The full studio pipeline and image/voice model selectors are not connected yet. No generation, charges or provider calls happen here.':'إعداد فقط: الأربع تعليمات دي بتتحفظ منفصلة. مراحل الاستوديو الكاملة واختيار موديلات الصور والصوت لسه غير موصولة. الحفظ لا يولّد محتوى ولا يخصم رصيد ولا يستدعي مزود.'}</p><div class="aiModuleGrid" data-module-group="studio"></div><p class="mut small">${en?'Catalog facts, fresh order consent, payment checks and review gates stay independent.':'حقائق الكتالوج، الموافقة الجديدة على ملخص الأوردر، التحقق من الدفع ومراجعة الإرسال مستقلين عن أي تعليمات.'}</p>`;
 for(const m of res.data.modules){const title=AI_MODULE_LABELS[m.key]?.[en?1:0]||m.key,studio=m.key.startsWith('studio_'),detail=document.createElement('details');detail.className='aiModule';detail.dataset.aiModule=m.key;
 detail.innerHTML=`<summary>${esc(title)} <span class="mut small" data-module-saved>${aiModuleSummary(m.instruction,en)}</span></summary><p class="mut small">${en?(studio?'Saved for the future studio pipeline, not applied to current caption generation.':'Used as knowledge/tone context in available reply drafts, below fixed safety rules.'):(AI_MODULE_HINTS[m.key]||'حدد طريقة التفكير والأسلوب لهذه المرحلة. الإعداد محفوظ فقط لحين توصيل مراحل الاستوديو.')}</p><label class="fld"><span>${esc(title)}</span><textarea rows="4" maxlength="2000" aria-label="${esc(title)}"></textarea></label><button data-action="saveAiModule" data-module="${m.key}">${en?'Save this section':'احفظ القسم ده'}</button><p class="mut small" role="status" data-module-status></p>`;
 detail.querySelector('textarea').value=m.instruction;panel.querySelector(`[data-module-group="${studio?'studio':'sales'}"]`).append(detail);
 }
 const shippingBlock=panel.querySelector('[data-ai-module="shipping"]');if(shippingBlock)await loadMerchantShipping(shippingBlock,gen,auth,tenant);
}
const EGYPT_SHIPPING_REGIONS=["القاهرة", "الجيزة", "الإسكندرية", "القليوبية", "الشرقية", "الدقهلية", "الغربية", "المنوفية", "البحيرة", "كفر الشيخ", "دمياط", "بورسعيد", "الإسماعيلية", "السويس", "الفيوم", "بني سويف", "المنيا", "أسيوط", "سوهاج", "قنا", "الأقصر", "أسوان", "البحر الأحمر", "الوادي الجديد", "مطروح", "شمال سيناء", "جنوب سيناء"];
let shippingConfig=null;
async function loadMerchantShipping(block,gen,auth,tenant){
 const res=await api(`/api/tenants/${tenant}/merchant-shipping`);if(gen!==aiModuleLoad||auth!==authGen||tenant!==tenantId||!block.isConnected)return;
 const box=document.createElement('div');box.className='merchantShipping';block.insertBefore(box,block.querySelector('p'));
 if(res.status!==200){box.textContent=res.data.error||tr('errGeneric');return;}
 shippingConfig=res.data;const en=hdRoot.lang==='en';box.innerHTML=`<p>${res.data.configured?(en?'Egypt · EGP only. Default':'مصر · EGP فقط. الافتراضي'):(en?'Legacy provisional prices, no saved merchant policy. Default':'أسعار قديمة مبدئية، لم تحفظ سياسة بعد. الافتراضي')}: <b>${res.data.defaultPrice??'—'}</b> · ${Object.keys(res.data.overrides).length} ${en?'region overrides':'أسعار مناطق'}</p><button data-action="openMerchantShipping">${en?'Edit shipping':'تعديل الشحن'}</button>`;
}
function closeMerchantShipping(){const d=document.querySelector('#shippingDialog');if(d?.dataset.saving==='true')return;d?.close();d?.remove();}
function addShippingRegion(name='',price=''){
 const d=$('shippingDialog');if(!d||d.dataset.saving==='true'||d.querySelectorAll('.shippingRow').length>=100)return;const row=document.createElement('div');row.className='shippingRow';const en=hdRoot.lang==='en';
 row.innerHTML=`<input data-shipping-region maxlength="80" aria-label="${en?'Governorate / region':'المحافظة / المنطقة'}" placeholder="${en?'Governorate / region':'المحافظة / المنطقة'}"><input data-shipping-price type="number" min="0" max="100000" step="0.01" required aria-label="${en?'Price':'السعر'}"><button data-action="removeShippingRegion" aria-label="${en?'Delete':'حذف'}">×</button>`;row.querySelector('[data-shipping-region]').value=name;row.querySelector('[data-shipping-price]').value=price;row.querySelector('[data-shipping-price]').dataset.shippingGovernorate=name;d.querySelector('[data-shipping-overrides]').append(row);
}
function openMerchantShipping(){
 closeMerchantShipping();if(!shippingConfig||$('shippingDialog'))return;const en=hdRoot.lang==='en',d=document.createElement('dialog');d.id='shippingDialog';d.dir=en?'ltr':'rtl';d.lang=en?'en':'ar';d.dataset.revision=shippingConfig.revision;
 d.innerHTML=`<div class="shippingHead"><h3>${en?'Shipping':'الشحن'}</h3><button data-action="cancelMerchantShipping" aria-label="${en?'Close':'إغلاق'}">×</button></div><p>${en?'Use the region price when listed, otherwise use the default. Egypt and EGP only in this version.':'لو المنطقة مش في القائمة بيتحسب السعر الافتراضي. النسخة الحالية مصر وEGP فقط.'}</p><div class="shippingTop"><label>${en?'Country':'البلد'}<input value="${en?'Egypt':'مصر'}" readonly></label><label>${en?'Currency':'العملة'}<input value="EGP" readonly></label><label>${en?'Default shipping price':'سعر الشحن الافتراضي'}<input data-shipping-default type="number" min="0" max="100000" step="0.01" required></label></div><div class="row"><b>${en?'Region prices':'أسعار حسب المحافظة'}</b><button data-action="fillEgyptShipping">${en?'Fill Egypt regions':'املأ مناطق مصر'}</button></div><div data-shipping-overrides></div><button data-action="addShippingRegion">${en?'Add region':'ضيف محافظة'}</button><p class="mut small">${en?'Saving applies to new summaries only, not old orders or external shipping.':'الحفظ للملخصات الجديدة فقط، مش تغيير أوردر قديم أو شحن خارجي.'}</p><p role="status" data-shipping-status></p><div class="shippingFooter"><button data-action="saveMerchantShipping">${en?'Save':'حفظ'}</button><button data-action="cancelMerchantShipping">${en?'Cancel':'إلغاء'}</button></div>`;
 d.querySelector('[data-shipping-default]').value=shippingConfig.defaultPrice??0;document.body.append(d);for(const[n,v]of Object.entries(shippingConfig.overrides))addShippingRegion(n,v);if(!Object.keys(shippingConfig.overrides).length)fillEgyptShipping();d.addEventListener('cancel',e=>{e.preventDefault();closeMerchantShipping()});d.showModal();
}
function fillEgyptShipping(){const d=$('shippingDialog');if(!d||d.dataset.saving==='true')return;const existing=new Set([...d.querySelectorAll('[data-shipping-region]')].map(e=>e.value.trim()));for(const n of EGYPT_SHIPPING_REGIONS)if(!existing.has(n))addShippingRegion(n,d.querySelector('[data-shipping-default]').value);}
async function saveMerchantShipping(){
 const box=$('shippingDialog');if(!box||box.dataset.saving==='true')return;const auth=authGen,tenant=tenantId,gen=aiModuleLoad,en=hdRoot.lang==='en',status=box.querySelector('[data-shipping-status]'),def=box.querySelector('[data-shipping-default]'),rows=[...box.querySelectorAll('.shippingRow')],controls=[...box.querySelectorAll('input,button')];
 if(!def.reportValidity()||rows.some(r=>!r.querySelector('[data-shipping-price]').reportValidity()))return;
 const entries=rows.map(r=>[r.querySelector('[data-shipping-region]').value.trim(),Number(r.querySelector('[data-shipping-price]').value)]);
 if(entries.some(([n])=>!n||['__proto__','constructor','prototype'].includes(n))||new Set(entries.map(([n])=>n)).size!==entries.length){status.textContent=en?'Enter unique, valid regions.':'اكتب مناطق صحيحة من غير تكرار.';return;}
 const payload={expectedRevision:Number(box.dataset.revision),defaultPrice:Number(def.value),overrides:Object.fromEntries(entries)};box.dataset.saving='true';controls.forEach(e=>e.disabled=true);
 try{const res=await api(`/api/tenants/${tenant}/merchant-shipping`,{method:'PUT',body:JSON.stringify(payload)});if(auth!==authGen||tenant!==tenantId||gen!==aiModuleLoad||!box.isConnected)return;
 status.textContent=res.status===200?(en?'Saved for new summaries.':'اتحفظت للملخصات الجديدة.'):res.data.error||tr('errGeneric');if(res.status===200){shippingConfig=res.data;box.dataset.revision=res.data.revision;lastSummary=null;$('oSummary').innerHTML='';await loadGovernorates();const b=document.querySelector('.merchantShipping b');if(b)b.textContent=res.data.defaultPrice;}
 }catch{if(auth===authGen&&tenant===tenantId&&box.isConnected)status.textContent=tr('errGeneric');}finally{box.dataset.saving='false';if(box.isConnected)controls.forEach(e=>e.disabled=false);}
}

function animateNabih(button){const en=hdRoot.lang==='en';button.classList.remove('nabihWave');void button.offsetWidth;button.classList.add('nabihWave');const status=$('nabihGreeting');if(status)status.textContent=en?'Hello! Ready to review your store settings. This is a local UI greeting.':'أهلًا! جاهز نرتب إعدادات متجرك. دي تحية من الواجهة، مش رد ذكاء اصطناعي.';button.addEventListener('animationend',()=>button.classList.remove('nabihWave'),{once:true});if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)button.classList.remove('nabihWave');}
async function saveAiModule(module){
 if(!Object.hasOwn(AI_MODULE_LABELS,module))return;
 const block=document.querySelector(`[data-ai-module="${module}"]`);if(!block||block.dataset.saving==='true')return;
 const auth=authGen,tenant=tenantId,gen=aiModuleLoad,button=block.querySelector('[data-action="saveAiModule"]'),status=block.querySelector('[data-module-status]'),input=block.querySelector('textarea'),instruction=input.value;
 block.dataset.saving='true';button.disabled=true;input.disabled=true;
 status.textContent=hdRoot.lang==='ar'?'جارٍ حفظ القسم...':'Saving this section...';
 try{
  const res=await api(`/api/tenants/${tenant}/ai-modules/${module}`,{method:'PUT',body:JSON.stringify({instruction})});
  if(auth!==authGen||tenant!==tenantId||gen!==aiModuleLoad||!block.isConnected)return;
  status.textContent=res.status===200?(hdRoot.lang==='ar'?'اتحفظ القسم ده.':'This section is saved.'):(res.data.error||tr('errGeneric'));
  if(res.status===200)block.querySelector('[data-module-saved]').textContent=aiModuleSummary(instruction,hdRoot.lang==='en');
 }catch{
  if(auth===authGen&&tenant===tenantId&&gen===aiModuleLoad&&block.isConnected)status.textContent=tr('errGeneric');
 }finally{
  block.dataset.saving='false';if(block.isConnected){button.disabled=false;input.disabled=false;}
 }
}

async function saveNabihPrompt(){
 if(nabihPromptPending)return;const ctx={auth:authGen,tenant:tenantId,generation:assistantPromptGeneration},input=$('npMerchant'),instruction=input.value,pending={};nabihPromptPending=pending;$('npSave').disabled=true;
 localizedMsg('npMsg','npSaving',false);
 try{const {status,data}=await api(`/api/tenants/${ctx.tenant}/prompts`,{method:'PUT',body:JSON.stringify({merchantInstruction:instruction})});
 if(ctx.auth!==authGen||ctx.tenant!==tenantId||ctx.generation!==assistantPromptGeneration)return;
 if(status!==200)return localizedMsg('npMsg',status===403?'npForbidden':'npSaveUnknown',false);
 localizedMsg('npMeta','npStoredConfirmed',true);if(input.value!==instruction){localizedMsg('npMsg','npSavedNewerDraft',true);return;}
 localizedMsg('npMsg','npSaved',true);
 }finally{if(nabihPromptPending===pending){nabihPromptPending=null;if(ctx.auth===authGen&&ctx.tenant===tenantId)$('npSave').disabled=false;}}
}

// تهيئة التاجر (060): لافتة نظرة عامة + معالج. الخطوات المشتقة تتم بالفعل ولا تقبل تأشيرًا؛
// الإكمال إرشاد فقط ولا يقيّد أي قسم، والإخفاء لا يمحو التقدم.
const OB_STEPS = {
  store_profile: { t: 'obkStoreProfile', view: 'settings' },
  first_product: { t: 'obkFirstProduct', view: 'products' },
  stock_alert: { t: 'obkStockAlert', view: 'products' },
  nabih_prompt: { t: 'obkNabihPrompt', view: 'assistant' },
  payment_instructions: { t: 'obkPaymentInstructions', view: 'settings' },
  channel_link: { t: 'obkChannelLink', view: 'linking' },
  quotes_boundary: { t: 'obkQuotesBoundary', view: 'inbox' },
};
let lastOb = null;
async function loadOnboarding() {
  const { status, data } = await api(`/api/tenants/${tenantId}/onboarding`);
  if (status !== 200) {
    lastOb = null; $('obBanner').classList.add('hidden'); $('obSteps').replaceChildren();
    $('obFill').style.width = '0%'; $('obFill2').style.width = '0%';
    $('obDismiss').hidden = true; $('obProgress2').textContent = tr('obUnverified');
    msg('obMsg', data.error || tr('obLoadFail'), false); return;
  }
  lastOb = data;
  renderOnboarding();
}
function renderOnboarding() {
  const data = lastOb;
  const pct = Math.round((data.doneCount / data.total) * 100);
  const banner = $('obBanner');
  if (banner) {
    banner.classList.toggle('hidden', data.complete || data.dismissed);
    $('obProgress').textContent = tr('obStepsLbl', { done: data.doneCount, total: data.total });
    $('obFill').style.width = pct + '%';
  }
  if ($('obSteps')) {
    $('obProgress2').textContent = data.complete ? tr('obComplete') : tr('obStepsLbl', { done: data.doneCount, total: data.total });
    $('obFill2').style.width = pct + '%';
    $('obDismiss').hidden = !data.canManage;
    $('obSteps').innerHTML = data.steps.map((s) => {
      const meta = OB_STEPS[s.key];
      const act = s.kind === 'confirm'
        ? (data.canManage ? `<button data-action="confirmObStep" data-step="${esc(s.key)}" data-done="${s.done ? 'false' : 'true'}">${s.done ? tr('obUndo') : tr('obConfirm')}</button>` : `<span class="mut small">${tr('obSettingsOnly')}</span>`)
        : (!s.done ? `<button class="ghost" data-action="showView" data-view="${esc(meta ? meta.view : '')}">${tr('obGo')}</button>` : '');
      const kind = s.kind === 'derived' ? `<span class="mut small">${tr('obDerived')}</span>` : '';
      return `<div class="obStep"><div class="obStepText">${meta ? tr(meta.t) : esc(s.key)} ${kind}</div><div class="obStepControls"><span class="pill ${s.done ? 'ok' : ''}">${s.done ? tr('obDonePill') : tr('obLeftPill')}</span>${act}</div></div>`;
    }).join('');
  }
}
async function confirmObStep(step, done = true) {
  const { status, data } = await api(`/api/tenants/${tenantId}/onboarding`, { method: 'PUT', body: JSON.stringify({ step, done }) });
  if (status === 200) { msg('obMsg', done ? tr('obConfirmed') : tr('obUnconfirmed'), true); lastOb = data; await loadOnboarding(); $('obMsg').scrollIntoView({ block: 'nearest' }); }
  else msg('obMsg', data.error || tr('errGeneric'), false);
}
async function dismissOnboarding() {
  const { status, data } = await api(`/api/tenants/${tenantId}/onboarding/dismiss`, { method: 'POST', body: '{}' });
  if (status === 200) { msg('obMsg', tr('obDismissedMsg'), true); loadOnboarding(); }
  else msg('obMsg', data.error || tr('errGeneric'), false);
}
async function loadConversations(more=false) {
 const cursor=more?convNextCursor:null;if(more&&!cursor)return;const generation=++convLoadGeneration,auth=authGen,tenant=tenantId;const button=$('convMore');if(button)button.disabled=true;if(!more){lastConvRows=[];lastConvs=[];convNextCursor=null;renderConvs();}
 try{const {status,data}=await api(`/api/tenants/${tenantId}/inbox/conversations${cursor?'?cursor='+encodeURIComponent(cursor):''}`);if(generation!==convLoadGeneration||auth!==authGen||tenant!==tenantId)return;if(status!==200){if($('convScope'))$('convScope').textContent=data.error||tr('errGeneric');return;}const incoming=data.conversations||[];lastConvRows=more?[...lastConvRows,...incoming.filter(x=>!lastConvRows.some(c=>c.id===x.id))]:incoming;lastConvs=lastConvRows.map(c=>c.id);convNextCursor=data.nextCursor||null;convAsOf=data.asOf||null;renderConvs();}finally{if(generation===convLoadGeneration&&button)button.disabled=false;}
}
function setInboxFilter(value){if(!['open','resolved','drafts'].includes(value))return;inboxFilter=value;renderConvs();}
function renderConvs() {
 document.querySelectorAll('[data-action="setInboxFilter"]').forEach(b=>{b.classList.toggle('ghost',b.dataset.filter!==inboxFilter);b.setAttribute('aria-pressed',String(b.dataset.filter===inboxFilter));});
 if($('convMore'))$('convMore').hidden=!convNextCursor;if($('convScope'))$('convScope').textContent=tr('convLoadedScope',{n:lastConvRows.length})+(convAsOf?' · '+new Date(convAsOf).toLocaleString(dtLocale()):'');
  const visible=lastConvRows.map((c,i)=>({c,i})).filter(({c})=>(inboxFilter==='drafts'?c.hasDraft:c.status===inboxFilter)&&(!inboxSearch||(c.customerName+' '+c.lastMessage).toLocaleLowerCase().includes(inboxSearch.toLocaleLowerCase())));
  $('convList').innerHTML = visible.map(({c,i})=>convRow(c,i)).join('') || `<p class="mut">${tr('noConvs')}</p>`;
  if ($('ovConvs')) {
    renderOvStats();
    $('ovConvsList').innerHTML = lastConvRows.slice(0, 5).map(convRow).join('') || `<p class="mut">${tr('noConvs')}</p>`;
  }
}
// --- التعليقات (076): وارد محاكى موسوم + مسودات ردود ببوابة بشرية ---
let commentWorkflowSaving=null;
let commentPreviewVariant=0;
const commentReplyPending=new Map(),commentReplyUncertain=new Set(),commentApprovalReviewed=new Set();
let commentNotificationGen=0,commentLoadGen=0,commentFilter='open',commentChannelFilter='all',commentWorkflowState=null,commentWorkflowGen=0,commentProductOptions=[],commentPostMappings=[];
function validCommentRead(data){const date=x=>typeof x==='string'&&Number.isFinite(Date.parse(x));return data&&typeof data.truncated==='boolean'&&Array.isArray(data.comments)&&data.comments.length<=50&&new Set(data.comments.map(c=>c?.id)).size===data.comments.length&&data.comments.every(c=>c&&/^cmt_[A-Za-z0-9_-]+$/.test(c.id)&&['open','resolved'].includes(c.status)&&['simulated-facebook','simulated-instagram'].includes(c.channel)&&typeof c.body==='string'&&typeof c.postRef==='string'&&typeof c.commenterName==='string'&&date(c.createdAt)&&Array.isArray(c.replies)&&new Set(c.replies.map(r=>r?.id)).size===c.replies.length&&c.replies.every(r=>r&&/^crp_[A-Za-z0-9_-]+$/.test(r.id)&&typeof r.body==='string'&&['draft','posted'].includes(r.status)&&['public','private'].includes(r.replyKind)&&typeof r.superseded==='boolean'&&date(r.createdAt)&&date(r.availableAt)&&(r.postedAt===null||date(r.postedAt))));}
async function loadComments(preserveDrafts=false){
 if(!tenantId)return;const gen=++commentLoadGen,auth=authGen,tenant=tenantId;if(!preserveDrafts){commentsData=[];commentsTruncated=false;renderComments();}$('cmLoadStatus').textContent=hdRoot.lang==='ar'?'جارٍ تحميل التعليقات...':'Loading comments...';
 const res=await api(`/api/tenants/${tenant}/comments`);if(gen!==commentLoadGen||auth!==authGen||tenant!==tenantId)return;
 if(res.status!==200||!validCommentRead(res.data)){localizedMsg('cmLoadStatus',preserveDrafts?'cmRefreshOldVisible':'cmRefreshCleared',false);renderOvComments();return false;}
 commentsData=res.data.comments;commentsTruncated=res.data.truncated===true;renderComments(preserveDrafts);renderOvComments();localizedMsg('cmLoadStatus',commentsTruncated?'cmLoadedTruncated':'cmLoaded',true,{count:commentsData.length});return true;
}
function filterComments(value){if(['open','resolved','all'].includes(value))commentFilter=value;renderComments();}
function filterCommentChannel(){commentChannelFilter=$('cmChannelFilter').value;renderComments();}
async function loadCommentWorkflow(){
 if(commentWorkflowSaving?.auth===authGen&&commentWorkflowSaving?.tenant===tenantId)return;
 void loadCommentNotificationRehearsal();const panel=$('cmWorkflowPanel'),auth=authGen,tenant=tenantId,gen=++commentWorkflowGen;if(!panel)return;panel.replaceChildren();commentWorkflowState=null;commentProductOptions=[];commentPostMappings=[];$('cmPostMapPanel')?.replaceChildren();$('cmSimProductWrap')?.replaceChildren();
 const res=await api(`/api/tenants/${tenant}/comment-workflow`);if(auth!==authGen||tenant!==tenantId||gen!==commentWorkflowGen)return;
 if(res.status!==200){panel.textContent=hdRoot.lang==='ar'?'إعدادات التعليقات غير متاحة لصلاحياتك.':'Comments configuration unavailable.';return;}
 const pr=await api(`/api/tenants/${tenant}/comment-workflow/products`);if(auth!==authGen||tenant!==tenantId||gen!==commentWorkflowGen)return;commentProductOptions=pr.status===200&&Array.isArray(pr.data.products)?pr.data.products:[];const productNote=pr.status!==200?'تعذّر تحميل سياق المنتجات. أعد تحميل الإعدادات.':pr.data.truncated?'تظهر أحدث 100 سلعة متاحة فقط.':'';const maps=await api(`/api/tenants/${tenant}/comment-workflow/post-products`);if(auth!==authGen||tenant!==tenantId||gen!==commentWorkflowGen)return;commentPostMappings=maps.status===200&&Array.isArray(maps.data.mappings)?maps.data.mappings:[];commentWorkflowState=res.data;renderCommentWorkflow();renderCommentPostMaps();if(maps.status!==200){$('cmMapStatus').textContent='تعذّر تحميل روابط المنشورات. أعد تحميل الإعدادات قبل التعديل.';$('cmPostMapPanel').querySelectorAll('input,select,button').forEach(x=>x.disabled=true);}else if(maps.data.truncated)$('cmMapStatus').textContent='تظهر أحدث 100 علاقة فقط. لا تعدّل علاقة قديمة غير ظاهرة قبل تحميلها.';const simProduct=$('cmSimProductWrap');if(simProduct){simProduct.innerHTML=commentProductSelect('cmSimProduct');if(productNote){const note=document.createElement('p');note.textContent=productNote;simProduct.append(note);}}localizeCommentConfigLabels();
}
function commentProductSelect(id){return `<label class="fld"><span data-cm-config-label="m0">سياق منتج للاختبار المحلي فقط، ليس ربطًا بمنشور</span><select id="${id}"><option value="" data-cm-config-label="m1">بدون منتج، الرد العادي</option>${commentProductOptions.map(x=>`<option value="${esc(x.id)}">${esc(x.title)} · ${esc(x.price)} جنيه</option>`).join('')}</select></label>`;}
function renderCommentPostMaps(){
 const el=$('cmPostMapPanel');if(!el)return;
 el.innerHTML=`<h2><span data-cm-config-label="m2">ربط منشور بسلعة، محلي تجريبي</span></h2><p class="mut"><span data-cm-config-label="m3">مرجع يكتبه التاجر للاختبار فقط. ليس إثبات منشور أو حساب على ميتا. التعليق التجريبي بنفس القناة والمرجع يستخدم السلعة المحفوظة تلقائيًا.</span></p><label class="fld"><span data-cm-config-label="m4">القناة</span><select id="cmMapChannel"><option value="simulated-facebook" data-cm-config-label="m5">فيسبوك تجريبي</option><option value="simulated-instagram" data-cm-config-label="m6">إنستجرام تجريبي</option></select></label><label class="fld"><span data-cm-config-label="m7">مرجع المنشور المحلي</span><input id="cmMapPost" maxlength="200" value="منشور تجريبي محلي"></label>${commentProductSelect('cmMapProduct')}<label><input id="cmMapActive" type="checkbox" checked><span data-cm-map-active> الربط فعّال محليًا</span></label><button data-action="saveCommentPostMap"><span data-cm-config-label="m8">احفظ ربط المنشور التجريبي</span></button><p id="cmMapStatus" role="status"></p><div id="cmMapList"></div>`;
 for(const[index,m]of commentPostMappings.entries()){const row=document.createElement('p');row.textContent=m.postRef+' · '+(m.channel==='simulated-facebook'?'فيسبوك':'إنستجرام')+' · '+(commentProductOptions.find(x=>x.id===m.productId)?.title||'سلعة غير متاحة حاليًا')+' · '+(m.active?'فعّال':'متوقف')+' · نسخة '+m.version;const edit=document.createElement('button');edit.className='ghost';edit.dataset.action='editCommentPostMap';edit.dataset.idx=index;edit.textContent='عدّل هذا الربط';row.append(edit);el.querySelector('#cmMapList').append(row);}
 localizeCommentConfigLabels();
}
function editCommentPostMap(index){const m=commentPostMappings[index];if(!m||$('cmMapChannel').disabled)return;$('cmMapChannel').value=m.channel;$('cmMapPost').value=m.postRef;$('cmMapActive').checked=m.active;$('cmMapProduct').value=m.productId;$('cmMapPost').focus({preventScroll:true});$('cmMapPost').scrollIntoView({block:'nearest',behavior:'instant'});}
async function regenerateCommentDrafts(cid){const auth=authGen,tenant=tenantId;const r=await api(`/api/tenants/${tenant}/comments/${encodeURIComponent(cid)}/regenerate`,{method:'POST',body:'{}'});if(auth!==authGen||tenant!==tenantId)return;msg('cmMsg',r.status===200?(r.data.duplicate?cmText('النسخة الحالية مجهزة بالفعل.','Drafts for the current version are already prepared.'):cmText('اتجهزت مسودات جديدة، والقديمة محفوظة كمتجاوزة.','New drafts prepared. Earlier drafts stay saved as superseded.')):r.data.error||tr('errGeneric'),r.status===200);if(r.status===200)await loadComments();}
async function saveCommentPostMap(){
 const auth=authGen,tenant=tenantId,gen=commentWorkflowGen,panel=$('cmPostMapPanel'),channel=$('cmMapChannel').value,postRef=$('cmMapPost').value;
 const old=commentPostMappings.find(x=>x.channel===channel&&x.postRef===postRef),body={channel,postRef,productId:$('cmMapProduct').value,active:$('cmMapActive').checked,expectedVersion:old?.version||0};
 const controls=[...panel.querySelectorAll('input,select,button')];if(controls.some(x=>x.disabled))return;controls.forEach(x=>x.disabled=true);
 try{const r=await api(`/api/tenants/${tenant}/comment-workflow/post-products`,{method:'PUT',body:JSON.stringify(body)});if(auth!==authGen||tenant!==tenantId||gen!==commentWorkflowGen)return;if(r.status!==200){$('cmMapStatus').textContent=r.data.error||tr('errGeneric');return;}commentPostMappings=r.data.mappings;renderCommentPostMaps();$('cmMapStatus').textContent=cmText('اتحفظ الربط المحلي. المعاينة والتعليقات الجديدة تستخدمه، من غير إرسال خارجي.','Local mapping saved. Preview and new comments use it. No external sending.');}finally{controls.forEach(x=>{if(x.isConnected)x.disabled=false;});}
}
function renderCommentWorkflow(){
 const p=$('cmWorkflowPanel');if(!p||!commentWorkflowState)return;const st=commentWorkflowState;
 p.innerHTML=`<h2><span data-cm-config-label="r0">قواعد نبيه للتعليقات</span></h2><p class="mut"><span data-cm-config-label="r1">أول قاعدة مفعّلة تنطبق هي اللي تجهّز الرد. محاكاة محلية فقط: لا نشر تلقائي، لا رسالة خارجية، ولا خصم رصيد.</span></p><label class="cmEnable"><input type="checkbox" id="cmWorkflowEnabled" ${st.enabled?'checked':''}><span data-cm-workflow-enabled> تجهيز المسودات بالقواعد ${st.enabled?'شغّال محليًا':'متوقف'}</span></label><p class="mut small"><span data-cm-config-label="r2">لو فعّلتها، القواعد القديمة في قسم الأتمتة مش هتتطبق على التعليقات الجديدة. القواعد هنا لها الأولوية حتى عند إيقافها.</span></p><div class="row wrap"><button class="ghost" data-action="newCommentRule" data-preset="price"><span data-cm-config-label="r3">قالب سؤال السعر</span></button><button class="ghost" data-action="newCommentRule" data-preset="all"><span data-cm-config-label="r4">رد على الكل</span></button><button data-action="newCommentRule" data-preset="blank"><span data-cm-config-label="r5">قاعدة جديدة</span></button></div><div id="cmWorkflowRules"></div><div class="row wrap"><button data-action="saveCommentWorkflow"><span data-cm-config-label="r6">احفظ الترتيب والإعدادات</span></button><button class="ghost" data-action="loadCommentWorkflow"><span data-cm-config-label="r7">إلغاء التعديلات وإعادة التحميل</span></button></div><p id="cmWorkflowStatus" role="status" class="mut small"></p><details id="cmWorkflowPreview"><summary><span data-cm-config-label="r8">معاينة القواعد المحفوظة بدون تسجيل تعليق</span></summary><label class="fld"><span data-cm-config-label="r9">اسم العميل</span><input id="cmPreviewName" value="عميل تجريبي" maxlength="120"></label><label class="fld"><span data-cm-config-label="r10">التعليق</span><textarea id="cmPreviewText" maxlength="2000">بكام؟</textarea></label><label class="fld"><span data-cm-config-label="r11">القناة</span><select id="cmPreviewChannel"><option value="simulated-facebook" data-cm-config-label="r12">فيسبوك تجريبي</option><option value="simulated-instagram" data-cm-config-label="r13">إنستجرام تجريبي</option></select></label>${commentProductSelect('cmPreviewProduct')}<label class="fld"><span data-cm-config-label="r14">مرجع منشور محلي محفوظ، اتركه فارغًا للسياق اليدوي</span><input id="cmPreviewPost" maxlength="200"></label><label><input id="cmPreviewTop" type="checkbox" checked><span data-cm-config-label="r36"> تعليق أساسي</span></label><button data-action="previewCommentWorkflow"><span data-cm-config-label="r15">اعرض النتيجة المحفوظة</span></button><div id="cmPreviewResult" role="status"></div></details>`;
 for(const[ridx,r]of st.rules.entries()){
 const d=document.createElement('details');d.className='commentRuleEditor';d.dataset.ruleIndex=ridx;
 d.innerHTML=`<summary><span>${ridx+1}. ${esc(r.name)}</span><span class="pill" data-cm-rule-status>${r.enabled?'مفعّلة':'متوقفة'}</span></summary><label class="fld"><span data-cm-config-label="r16">اسم القاعدة</span><input data-rfield="name" maxlength="100"></label><label><input data-rfield="enabled" type="checkbox"><span data-cm-config-label="r33"> القاعدة مفعّلة</span></label><label class="fld"><span data-cm-config-label="r11">القناة</span><select data-rfield="channel"><option value="all" data-cm-config-label="r17">كل القنوات التجريبية</option><option value="simulated-facebook" data-cm-config-label="r12">فيسبوك تجريبي</option><option value="simulated-instagram" data-cm-config-label="r13">إنستجرام تجريبي</option></select></label><label class="fld"><span data-cm-config-label="r18">المطابقة</span><select data-rfield="trigger"><option value="all" data-cm-config-label="r19">كل التعليقات</option><option value="keywords" data-cm-config-label="r20">كلمات معينة</option></select></label><label class="fld"><span data-cm-config-label="r21">الكلمات، افصل بفاصلة</span><input data-rfield="keywords" maxlength="3000"></label><label><input data-rfield="topLevelOnly" type="checkbox"><span data-cm-config-label="r34"> التعليقات الأساسية فقط</span></label><label class="fld"><span data-cm-config-label="r22">ردود علنية، كل سطر صيغة مختلفة</span><textarea data-rfield="publicReplies" rows="3" maxlength="20000"></textarea></label><label class="fld"><span data-cm-config-label="r23">بداية رسالة خاصة، مسودة منفصلة</span><textarea data-rfield="privateMessage" rows="3" maxlength="2000"></textarea></label><p class="mut small"><span data-cm-config-label="r24">المتغيرات: {first_name} اسم العميل الأول، {full_name} الاسم كامل. الرد العادي لا يضيف سعرًا. سياق المنتج بالأسفل اختيار تجريبي صريح وليس ربط منشور حقيقي.</span></p><label><input data-rfield="productEnabled" type="checkbox"><span data-cm-config-label="r35"> رد مختلف عند اختيار سياق منتج تجريبي</span></label><label class="fld"><span data-cm-config-label="r25">ردود علنية لسياق المنتج، كل سطر صيغة</span><textarea data-rfield="productPublic" rows="2" maxlength="20000"></textarea></label><label class="fld"><span data-cm-config-label="r26">رسالة خاصة لسياق المنتج، مسودة محلية</span><textarea data-rfield="productPrivate" rows="3" maxlength="2000"></textarea></label><p class="mut small"><span data-cm-config-label="r27">المتغيرات الإضافية: {product_name} اسم المنتج، {product_price} سعر حالي بالجنيه. لا تأكيد مخزون أو شحن أو أوردر. المسودات القديمة تُمنع لو تغيّرت بيانات المنتج.</span></p><label class="fld"><span data-cm-config-label="r28">تأخير الإتاحة للمراجعة</span><select data-rfield="delaySeconds">${[0,30,60,120,300].map(n=>`<option data-cm-delay="${n}" value="${n}">${n===0?'فورًا':n+' ثانية'}</option>`).join('')}</select></label><p class="mut small"><span data-cm-config-label="r29">التأخير يمنع الاعتماد المحلي قبل الموعد. لا يوجد إرسال أو تنفيذ تلقائي عند انتهائه.</span></p><div class="row wrap"><button class="ghost" data-action="moveCommentRule" data-idx="${ridx}" data-delta="-1" ${ridx===0?'disabled':''}><span data-cm-config-label="r30">لفوق</span></button><button class="ghost" data-action="moveCommentRule" data-idx="${ridx}" data-delta="1" ${ridx===st.rules.length-1?'disabled':''}><span data-cm-config-label="r31">لتحت</span></button><button class="ghost" data-action="removeCommentRule" data-idx="${ridx}"><span data-cm-config-label="r32">احذف من الإعدادات</span></button></div>`;
 for(const el of d.querySelectorAll('[data-rfield]')){const k=el.dataset.rfield;if(k==='productEnabled')el.checked=r.productReply?.enabled===true;else if(k==='productPublic')el.value=(r.productReply?.publicReplies||[]).join('\n');else if(k==='productPrivate')el.value=r.productReply?.privateMessage||'';else if(el.type==='checkbox')el.checked=r[k];else el.value=Array.isArray(r[k])?r[k].join(k==='keywords'?'، ':'\n'):r[k];}p.querySelector('#cmWorkflowRules').append(d);
 }
localizeCommentConfigLabels();
}
function collectCommentWorkflow(){if(!commentWorkflowState)return null;return {enabled:$('cmWorkflowEnabled').checked,expectedVersion:commentWorkflowState.version,rules:[...document.querySelectorAll('.commentRuleEditor')].map(d=>{const prior=commentWorkflowState.rules[Number(d.dataset.ruleIndex)],r={id:prior.id};for(const el of d.querySelectorAll('[data-rfield]')){const k=el.dataset.rfield;r[k]=el.type==='checkbox'?el.checked:k==='delaySeconds'?Number(el.value):k==='keywords'?el.value.split(/[,،]/).map(v=>v.trim()).filter(Boolean):k==='publicReplies'?el.value.split('\n').map(v=>v.trim()).filter(Boolean):el.value;}r.productReply={enabled:r.productEnabled,publicReplies:r.productPublic.split('\n').map(v=>v.trim()).filter(Boolean),privateMessage:r.productPrivate};delete r.productEnabled;delete r.productPublic;delete r.productPrivate;return r;})};}
function syncCommentWorkflow(){const v=collectCommentWorkflow();if(v)commentWorkflowState={...commentWorkflowState,...v};}
function newCommentRule(preset){if(commentWorkflowSaving?.auth===authGen&&commentWorkflowSaving?.tenant===tenantId)return;if(!commentWorkflowState)return;syncCommentWorkflow();const price=preset==='price';commentWorkflowState.rules.push({id:'local-'+crypto.randomUUID(),name:price?'سؤال السعر':preset==='all'?'رد على الكل':'قاعدة جديدة',enabled:true,channel:'all',trigger:price?'keywords':'all',keywords:price?['بكام','السعر']:[],topLevelOnly:true,publicReplies:['أهلًا {first_name}، هنراجع استفسارك ونرد عليك.'],privateMessage:'أهلًا {first_name}، مهتم بأنهي منتج؟',delaySeconds:0});renderCommentWorkflow();const last=$('cmWorkflowRules').lastElementChild;if(last){last.open=true;last.scrollIntoView({block:'center',behavior:'instant'});}}
function moveCommentRule(index,delta){if(commentWorkflowSaving?.auth===authGen&&commentWorkflowSaving?.tenant===tenantId)return;syncCommentWorkflow();const rules=commentWorkflowState.rules,target=index+delta;if(target<0||target>=rules.length)return;[rules[index],rules[target]]=[rules[target],rules[index]];renderCommentWorkflow();}
function removeCommentRule(index){if(commentWorkflowSaving?.auth===authGen&&commentWorkflowSaving?.tenant===tenantId)return;syncCommentWorkflow();commentWorkflowState.rules.splice(index,1);renderCommentWorkflow();}
async function saveCommentWorkflow(){
 if(commentWorkflowSaving?.auth===authGen&&commentWorkflowSaving?.tenant===tenantId)return;
 const body=collectCommentWorkflow();if(!body)return;
 const panel=$('cmWorkflowPanel'),ctx={auth:authGen,tenant:tenantId,gen:commentWorkflowGen},disabled=[];
 commentWorkflowSaving=ctx;
 for(const el of panel.querySelectorAll('input,textarea,select,button')){disabled.push([el,el.disabled]);el.disabled=true;}
 const status=$('cmWorkflowStatus');status.textContent=hdRoot.lang==='ar'?'جارٍ حفظ القواعد، انتظر قبل التعديل...':'Saving rules. Wait before editing...';
 try{
  const res=await api(`/api/tenants/${ctx.tenant}/comment-workflow`,{method:'PUT',body:JSON.stringify(body)});
  if(ctx.auth!==authGen||ctx.tenant!==tenantId||ctx.gen!==commentWorkflowGen||panel!==$('cmWorkflowPanel'))return;
  if(res.status===200&&Array.isArray(res.data?.rules)&&Number.isInteger(res.data.version)){
   commentWorkflowState=res.data;renderCommentWorkflow();$('cmWorkflowStatus').textContent=cmText('اتحفظت القواعد بالترتيب. المعاينة والتعليقات الجديدة تستخدم النسخة المحفوظة.','Rules and order saved. Preview and new comments use the saved version.');
  }else status.textContent=res.data?.error||tr('errGeneric');
 }catch{
  if(ctx.auth===authGen&&ctx.tenant===tenantId&&ctx.gen===commentWorkflowGen&&panel===$('cmWorkflowPanel'))status.textContent=tr('errGeneric');
 }finally{
  if(commentWorkflowSaving===ctx)commentWorkflowSaving=null;
  for(const[el,was]of disabled)if(el.isConnected)el.disabled=was;
 }
}
async function previewCommentWorkflow(){const auth=authGen,tenant=tenantId;const res=await api(`/api/tenants/${tenant}/comment-workflow/preview`,{method:'POST',body:JSON.stringify({body:$('cmPreviewText').value,commenterName:$('cmPreviewName').value,channel:$('cmPreviewChannel').value,isTopLevel:$('cmPreviewTop').checked,variant:commentPreviewVariant++,productId:$('cmPreviewProduct').value,postRef:$('cmPreviewPost').value||null})});if(auth!==authGen||tenant!==tenantId)return;const out=$('cmPreviewResult');out.replaceChildren();if(res.status!==200){out.textContent=res.data.error||tr('errGeneric');return;}const x=res.data.preview;if(!x.matched){out.textContent=x.reason==='paused'?cmText('القواعد المحفوظة متوقفة.','Saved rules are paused.'):x.reason==='rendered_reply_too_long'?cmText('الرد بعد إضافة بيانات المنتج أطول من الحد المسموح. قصّر القالب.','Reply with product facts exceeds the limit. Shorten the template.'):cmText('مفيش قاعدة محفوظة مطابقة.','No saved rule matches.');return;}for(const[label,value]of [[cmText('القاعدة','Rule'),x.ruleName],[cmText('رد علني، مسودة','Public reply draft'),x.publicReply],[cmText('رسالة خاصة، مسودة لا تُرسل','Private message draft, not sent'),x.privateMessage],[cmText('تأخير المراجعة','Review delay'),x.delaySeconds+cmText(' ثانية',' seconds')]]){const el=document.createElement('p');el.className='cmPreviewBubble';el.textContent=label+': '+(value||cmText('بدون','None'));out.append(el);}}
async function simulateCustomComment(){const auth=authGen,tenant=tenantId;const res=await api(`/api/tenants/${tenant}/comments/simulate`,{method:'POST',body:JSON.stringify({postRef:$('cmSimPost').value,commenterName:$('cmSimName').value,body:$('cmSimText').value,channel:$('cmSimChannel').value,isTopLevel:$('cmSimTop').checked,productId:$('cmSimProduct')?.value||'',eventId:'comment-test-'+crypto.randomUUID()})});if(auth!==authGen||tenant!==tenantId)return;msg('cmMsg',res.status===201?(hdRoot.lang==='ar'?'اتسجل التعليق التجريبي. المسودات: ':'Test comment recorded. Drafts: ')+res.data.autoDrafts:res.data.error||tr('errGeneric'),res.status===201);if(res.status===201)await loadComments();}
async function loadCommentNotificationRehearsal(){const auth=authGen,tenant=tenantId,gen=++commentNotificationGen,el=$('cmNotificationRehearsal');if(!el)return;el.hidden=true;el.replaceChildren();if(sessionStorage.getItem('cmRehearsalOff')==='1')return;const r=await api(`/api/tenants/${tenant}/comments/notification-rehearsal`);if(auth!==authGen||tenant!==tenantId||gen!==commentNotificationGen)return;if(r.status===404){sessionStorage.setItem('cmRehearsalOff','1');return;}if(r.status!==200)return;el.hidden=false;el.innerHTML=`<details><summary><span data-cm-config-label="m9">تجربة إشعار تعليقات مصطنع، بلا ربط حساب</span></summary><p><span data-cm-config-label="m10">الخادم يولّد توقيع اختبار فقط. ليس تحققًا من ميتا أو استقبالًا حقيقيًا. لا نشر ولا إرسال ولا تكلفة.</span></p><label class="fld"><span data-cm-config-label="m11">قناة الاختبار</span><select id="cmFixturePlatform"><option value="instagram" data-cm-config-label="m12">إنستجرام مصطنع</option><option value="facebook" data-cm-config-label="m13">فيسبوك مصطنع</option></select></label><p>مرجع الوسيط المحلي: <bdi id="cmFixtureRef"></bdi></p><button data-action="useCommentFixtureMap"><span data-cm-config-label="m14">استخدم المرجع في ربط السلعة</span></button><label class="fld"><span data-cm-config-label="m15">معرّف تعليق وهمي ثابت لإعادة تجربة نفس الحدث</span><input id="cmFixtureId" maxlength="200" value="fixture-comment-1"></label><label class="fld"><span data-cm-config-label="m16">اسم وهمي</span><input id="cmFixtureName" maxlength="120" value="عميل وهمي"></label><label class="fld"><span data-cm-config-label="m17">نص وهمي</span><textarea id="cmFixtureText" maxlength="2000">بكام؟</textarea></label><button data-action="runCommentNotificationRehearsal"><span data-cm-config-label="m18">سجّل إشعار الاختبار وطبّق القواعد</span></button><p id="cmFixtureStatus" role="status"></p></details>`;localizeCommentConfigLabels();el.dataset.igRef=r.data.postRef;el.dataset.fbRef=r.data.facebookPostRef;$('cmFixtureRef').textContent=r.data.postRef;$('cmFixturePlatform').addEventListener('change',()=>{$('cmFixtureRef').textContent=$('cmFixturePlatform').value==='facebook'?el.dataset.fbRef:el.dataset.igRef;});}
function useCommentFixtureMap(){if(!$('cmMapPost')||$('cmMapPost').disabled)return;$('cmMapPost').value=$('cmFixtureRef').textContent;$('cmMapChannel').value=$('cmFixturePlatform').value==='facebook'?'simulated-facebook':'simulated-instagram';$('cmMapPost').focus({preventScroll:true});$('cmMapPost').scrollIntoView({block:'nearest',behavior:'instant'});}
async function runCommentNotificationRehearsal(){const auth=authGen,tenant=tenantId,gen=commentNotificationGen,el=$('cmNotificationRehearsal'),btn=el.querySelector('[data-action="runCommentNotificationRehearsal"]');btn.disabled=true;try{const r=await api(`/api/tenants/${tenant}/comments/notification-rehearsal`,{method:'POST',body:JSON.stringify({platform:$('cmFixturePlatform').value,commentId:$('cmFixtureId').value,username:$('cmFixtureName').value,text:$('cmFixtureText').value})});if(auth!==authGen||tenant!==tenantId||gen!==commentNotificationGen)return;$('cmFixtureStatus').textContent=r.status===201?cmText('اتسجل إشعار مصطنع. المسودات: ','Synthetic notification recorded. Drafts: ')+r.data.autoDrafts:r.status===200?cmText('نفس الحدث مسجل قبل كده، لم تتكرر المسودات.','This event is already recorded. No duplicate drafts.'):r.status===409?cmText('المعرّف نفسه وصل ببيانات مختلفة. لم يتغير التعليق السابق.','This ID arrived with different data. The earlier comment was not changed.'):r.data.error||tr('errGeneric');if([200,201].includes(r.status))await loadComments();}finally{if(btn.isConnected)btn.disabled=false;}}
function commentChannelLabel(ch) { return ch === 'simulated-instagram' ? tr('cmChanIg') : tr('cmChanFb'); }
function commentRow(c) {
  const replies = (c.replies || []).map((r) => `
    <div class="cmReply">
      ${r.superseded?`<span class="pill warn">${esc(tr('cmSuperseded'))}</span>`:''}<span class="pill ${r.status === 'posted' ? '' : 'warn'}">${r.status === 'posted' ? tr('cmPosted') : (r.auto ? tr('cmDraftAuto') : tr('cmDraft'))}</span>
      <span class="pill">${r.replyKind==='private'?tr('cmPrivateLocal'):tr('cmPublicLocal')}</span>${r.productContext?`<small>${r.productContext.localPostMapping?tr('cmMappedContext'):tr('cmManualContext')}: ${esc(r.productContext.title)}، ${esc(tr('cmContextPrice',{price:r.productContext.price}))}</small>`:''}<span class="cmReplyBody"><bdi>${esc(r.body)}</bdi></span>${r.availableAt&&new Date(r.availableAt)>new Date()?`<small>${esc(tr('cmAvailableAfter',{date:new Date(r.availableAt).toLocaleString(dtLocale())}))}</small>`:''}
      ${r.status === 'draft'&&!r.superseded ? `<button ${(r.availableAt&&new Date(r.availableAt)>new Date())||commentReplyUncertain.has(c.id+':'+r.id)||commentReplyPending.has(c.id+':'+r.id)?'disabled':''} class="ghost" data-action="postCommentReply" data-cid="${esc(c.id)}" data-rid="${esc(r.id)}">${r.replyKind==='private'?tr('cmApprovePrivate'):tr('cmPostBtn')}</button>${commentReplyUncertain.has(c.id+':'+r.id)?`<p class="mut">${esc(tr('cmApprovalUnknown'))}</p><button class="ghost" data-action="reviewCommentApproval" data-cid="${esc(c.id)}" data-rid="${esc(r.id)}">${esc(tr('cmApprovalReview'))}</button>${commentApprovalReviewed.has(c.id+':'+r.id)?`<button class="ghost" data-action="retryReviewedCommentApproval" data-cid="${esc(c.id)}" data-rid="${esc(r.id)}">${esc(tr('cmApprovalRetry'))}</button>`:''}`:''}` : ''}
    </div>`).join('');
  return `<div class="cmItem">
    <div class="row m6c"><span><bdi>${esc(c.commenterName)}</bdi> <span class="pill">${c.channel === 'simulated-instagram' ? '◎' : 'f'} ${commentChannelLabel(c.channel)}</span></span>
      <span class="pill ${c.status === 'resolved' ? '' : 'warn'}">${c.status === 'resolved' ? tr('cmResolved') : tr('cmOpen')}</span></div>
    <div class="mut fs12"><bdi>${esc(c.postRef)}</bdi> · ${new Date(c.createdAt).toLocaleString(dtLocale())}</div>
    <div class="cmBody"><bdi>${esc(c.body)}</bdi></div>
    ${c.notificationRehearsal?`<p class="mut">${esc(tr('cmFakeSource'))}</p>`:''}${replies}
    ${c.status === 'open' ? `<button class="ghost" data-action="regenerateCommentDrafts" data-cid="${esc(c.id)}">${esc(tr('cmRegenerate'))}</button><p class="mut small">${esc(tr('cmOldPreserved'))}</p><label class="fld">${esc(tr('cmKind'))}<select id="cm-kind-${esc(c.id)}"><option value="public">${esc(tr('cmPublicDraft'))}</option><option value="private">${esc(tr('cmPrivateDraft'))}</option></select></label><textarea id="cm-reply-${esc(c.id)}" rows="2" placeholder="${tr('cmReplyPh')}"></textarea>
      <button ${commentReplyUncertain.has(c.id)||commentReplyPending.has(c.id)?'disabled':''} data-action="draftCommentReply" data-cid="${esc(c.id)}">${tr('cmDraftBtn')}</button>${commentReplyUncertain.has(c.id)?`<p class="mut">${esc(tr('cmReplyReviewUnknown'))}</p><button class="ghost" data-action="startNewCommentReply" data-cid="${esc(c.id)}">${esc(tr('cmReplyStartNew'))}</button>`:''}` : ''}
  </div>`;
}
function renderComments(preserveDrafts=false) {
  const el = $('commentsList'); if (!el) return;
  const drafts=preserveDrafts?[...el.querySelectorAll('textarea,select')].map(x=>[x.id,x.value]):[];
  const rows=commentsData.filter(c=>(commentFilter==='all'||c.status===commentFilter)&&(commentChannelFilter==='all'||c.channel===commentChannelFilter));
  el.innerHTML=rows.map(commentRow).join('')||`<p class="mut">${commentsData.length?tr('cmNoMatch'):tr('cmEmpty')}</p>`;
  document.querySelectorAll('[data-action="filterComments"]').forEach(b=>{b.classList.toggle('ghost',b.dataset.filter!==commentFilter);b.setAttribute('aria-selected',String(b.dataset.filter===commentFilter));});
  for(const[id,value]of drafts){const input=document.getElementById(id);if(input&&el.contains(input))input.value=value;}
  const tn = $('cmTruncNote'); if (tn) tn.classList.toggle('hidden', !commentsTruncated);
}
// --- قواعد أتمتة مسودات الكومنتات (077): إدارة بقسم automation، تنفيذ يفحص قسم comments لمنشئ القاعدة ---
async function loadAutoRules() {
  const { data } = await api(`/api/tenants/${tenantId}/automation/rules`);
  if (data && Array.isArray(data.rules)) autoRulesData = data.rules.filter((r) => r.scope === 'comments');
  renderAutoRules();
}
function renderAutoRules() {
  const el = $('auRuleList'); if (!el) return;
  el.innerHTML = autoRulesData.map((r) =>
    `<div class="row m6c"><span><bdi>${esc(r.name)}</bdi> <span class="pill">${esc(r.matchText)}</span> <span class="mut fs12">${tr('auFires', { n: r.fireCount })}</span></span>
     <button class="ghost w90" data-action="toggleAutoRule" data-rid="${esc(r.id)}" data-on="${r.enabled ? '0' : '1'}">${r.enabled ? tr('auOff') : tr('auOn')}</button></div>`).join('')
    || `<p class="mut">${tr('auNoRules')}</p>`;
}
async function addCommentRule() {
  const name = ($('auRName') || {}).value || '', matchText = ($('auRMatch') || {}).value || '', replyTemplate = ($('auRTpl') || {}).value || '';
  const { data } = await api(`/api/tenants/${tenantId}/automation/rules`, { method: 'POST', body: JSON.stringify({ name, matchText, replyTemplate, scope: 'comments' }) });
  if (data && data.error) return msg('auMsg', data.error, false);
  msg('auMsg', data.note || tr('auAdded'), true);
  $('auRName').value = ''; $('auRMatch').value = ''; $('auRTpl').value = '';
  await loadAutoRules();
}
async function toggleAutoRule(rid, enabled) {
  const { data } = await api(`/api/tenants/${tenantId}/automation/rules/${encodeURIComponent(rid)}`, { method: 'POST', body: JSON.stringify({ enabled }) });
  if (data && data.error) return msg('auMsg', data.error, false);
  await loadAutoRules();
}

// --- حجوزات الخدمات (078): خانات محسوبة + دورة حياة صريحة، كلها بيانات محلية موسومة ---
let bkServices = [], bkServiceId = '', bkSetup = null, bkSlots = [], bkBookings = [], bkPicked = null, bkResources = [];
const bkDayNames = () => [tr('bkD0'), tr('bkD1'), tr('bkD2'), tr('bkD3'), tr('bkD4'), tr('bkD5'), tr('bkD6')];
const bkMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const bkMinFmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const bkFmtT = (iso, tz) => new Intl.DateTimeFormat(hdRoot.lang === 'en' ? 'en-GB' : 'ar-EG',
  { timeZone: tz || 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

async function loadBookingsView() {
  // اكتشاف بنطاق الحجوزات — موظف الحجوزات لا يملك قسم المنتجات
  const { data } = await api(`/api/tenants/${tenantId}/services`);
  bkServices = (data && data.services) || [];
  const sel = $('bkServiceSel');
  sel.innerHTML = bkServices.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join('')
    || `<option value="">${tr('bkNoService')}</option>`;
  bkServiceId = bkServices[0] ? bkServices[0].id : '';
  sel.value = bkServiceId;
  await bkServiceChanged();
}
async function bkServiceChanged() {
  bkServiceId = $('bkServiceSel').value;
  bkSetup = null; bkSlots = []; bkBookings = []; bkPicked = null;
  if (!bkServiceId) { renderBkAll(); return; }
  const { data } = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/setup`);
  if (data && data.error) { msg('bkSetupMsg', data.error, false); renderBkAll(); return; }
  bkSetup = data;
  await bkLoadTzPerm();
  const rs = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/resources`);
  bkResources = (rs.data && rs.data.resources) || [];
  const sl = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/slots`);
  bkSlots = (sl.data && sl.data.slots) || [];
  const bl = await api(`/api/tenants/${tenantId}/bookings`);
  bkBookings = ((bl.data && bl.data.bookings) || []).filter((b) => b.productId === bkServiceId);
  const cs = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/calendar-sources`);
  rcSources = (cs.data && cs.data.sources) || [];
  const rc = await api(`/api/tenants/${tenantId}/reconciliation?status=open`);
  rcItems = ((rc.data && rc.data.items) || []).filter((it) => it.productId === bkServiceId);
  renderBkAll();
}
let bkTzPerm = true;
let rcSources = [], rcItems = [];
async function bkLoadTzPerm() {
  const { data } = await api(`/api/tenants/${tenantId}/timezone`);
  bkTzPerm = !data || data.canConfirm !== false;
}
function bkFillTz() {
  const sel = $('bkTzSel');
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch {}
  if (!zones.length) zones = ['Africa/Cairo'];
  const cur = bkSetup && bkSetup.timezone ? bkSetup.timezone : 'Africa/Cairo';
  sel.innerHTML = zones.map((z) => `<option value="${esc(z)}"${z === cur ? ' selected' : ''}>${esc(z)}</option>`).join('');
}
function renderBkAll() {
  $('bkTzCard').classList.toggle('hidden', !bkSetup || bkSetup.timezoneConfirmed);
  if (bkSetup && !bkSetup.timezoneConfirmed) {
    bkFillTz();
    $('bkTzSel').disabled = !bkTzPerm;
    const btn = document.querySelector('[data-action="bkConfirmTz"]');
    if (btn) btn.disabled = !bkTzPerm;
    if (!bkTzPerm) msg('bkTzMsg', tr('bkTzNoPerm'), false);
  }
  $('bkSetup').classList.toggle('hidden', !bkSetup);
  $('bkSvcInfo').textContent = bkSetup ? tr('bkSvcInfoFmt', { d: bkSetup.product.durationMinutes, c: bkSetup.product.capacityPerSlot, tz: bkSetup.timezone }) : '';
  const days = bkDayNames();
  $('bkWindows').innerHTML = bkSetup && bkSetup.windows.length
    ? bkSetup.windows.map((w, i) => `<div class="row m6c"><span>${days[w.weekday]} ${bkMinFmt(w.startMin)} - ${bkMinFmt(w.endMin)}${bkScopePill(w.resourceId)}</span><button class="ghost w90" data-action="bkDelWindow" data-idx="${i}">${tr('bkDel')}</button></div>`).join('')
    : `<p class="mut">${tr('bkAvEmpty')}</p>`;
  $('bkBlackouts').innerHTML = bkSetup && bkSetup.blackouts.length
    ? bkSetup.blackouts.map((b) => `<div class="row m6c"><span>${bkFmtT(b.startsAt, bkSetup.timezone)} - ${bkFmtT(b.endsAt, bkSetup.timezone)}${bkScopePill(b.resourceId)} <bdi>${esc(b.reason || '')}</bdi></span><button class="ghost w90" data-action="bkToggleBlackout" data-id="${esc(b.id)}" data-on="${b.active ? '0' : '1'}">${b.active ? tr('bkBoOff') : tr('bkBoOn')}</button></div>`).join('')
    : `<p class="mut">${tr('bkBoEmpty')}</p>`;
  $('bkResources').innerHTML = bkResources.length
    ? bkResources.map((r) => `<div class="row m6c"><span><bdi>${esc(r.name)}</bdi>${r.active ? '' : ` <span class="pill danger">${tr('bkResOff')}</span>`}</span><button class="ghost w90" data-action="bkToggleResource" data-id="${esc(r.id)}" data-on="${r.active ? '0' : '1'}">${r.active ? tr('bkResDeactivate') : tr('bkResActivate')}</button></div>`).join('')
    : `<p class="mut">${tr('bkResEmpty')}</p>`;
  bkRenderScopeSelects();
  renderBkSlots();
  renderBkList();
  renderRc();
}
// --- تعارضات التقويم الخارجي (122): مصادر + استيراد محلي موسوم + حسم بنود ---
function renderRc() {
  const fld = $('rcSrcResFld');
  fld.classList.toggle('hidden', !bkResources.length);
  const scopeOpts = `<option value="">${tr('bkScopeAll')}</option>` + bkResources.filter((r) => r.active).map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  $('rcSrcRes').innerHTML = scopeOpts;
  $('rcSrcSel').innerHTML = rcSources.map((x) => `<option value="${esc(x.id)}">${esc(x.label || x.id)}</option>`).join('')
    || `<option value="">${tr('rcSrcNone')}</option>`;
  $('rcSrcList').innerHTML = rcSources.length
    ? rcSources.map((x) => `<div class="row m6c"><span><bdi>${esc(x.label || x.id)}</bdi>${x.resourceId ? ` — ${esc(bkResName(x.resourceId))}` : ` — ${tr('bkScopeAll')}`} <span class="mut fs12">(${tr('rcKindFixture')})</span></span></div>`).join('')
    : `<p class="mut">${tr('rcSrcEmpty')}</p>`;
  const tz = bkSetup ? bkSetup.timezone : 'Africa/Cairo';
  $('rcItems').innerHTML = rcItems.length
    ? rcItems.map((it) => `<div class="row m6c"><span><bdi>${esc(it.customerName)}</bdi> — ${tr('rcBookingAt')}: ${bkFmtT(it.bookingStartsAt, tz)}<br>
      <span class="mut fs12">${tr('rcBusyAt')}: ${bkFmtT(it.busyStartsAt, tz)} - ${bkFmtT(it.busyEndsAt, tz)}${it.busySummary ? ` — <bdi>${esc(it.busySummary)}</bdi>` : ''} (${esc(it.sourceLabel || '')})</span><br>
      <span class="rcActs">
        <select id="rcSlot-${esc(it.id)}">${bkSlots.map((sl) => `<option value="${esc(sl.startsAt)}">${bkFmtT(sl.startsAt, tz)}</option>`).join('')}</select>
        <input id="rcNote-${esc(it.id)}" placeholder="${tr('rcNotePh')}" maxlength="200">
        <button class="ghost" data-action="rcRebook" data-id="${esc(it.id)}">${tr('rcRebook')}</button>
        <button class="ghost" data-action="rcCancelB" data-id="${esc(it.id)}">${tr('rcCancelB')}</button>
        <button class="ghost" data-action="rcDismiss" data-id="${esc(it.id)}">${tr('rcDismiss')}</button>
      </span></span></div>`).join('')
    : `<p class="mut">${tr('rcItemsEmpty')}</p>`;
}
async function rcAddSource() {
  const label = $('rcSrcLabel').value.trim();
  const { data } = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/calendar-sources`, { method: 'POST', body: JSON.stringify({ label, resourceId: $('rcSrcRes').value || undefined }) });
  if (data && data.error) return msg('rcMsg', data.error, false);
  $('rcSrcLabel').value = '';
  await bkServiceChanged();
}
async function rcImport() {
  const sourceId = $('rcSrcSel').value;
  if (!sourceId) return msg('rcMsg', tr('rcSrcRequired'), false);
  const { data } = await api(`/api/tenants/${tenantId}/calendar-sources/${encodeURIComponent(sourceId)}/import`, { method: 'POST', body: JSON.stringify({ icsText: $('rcIcs').value }) });
  if (data && data.error) return msg('rcMsg', data.error, false);
  msg('rcMsg', tr('rcImported', { i: data.imported, u: data.updated, x: data.unchanged, r: data.removed, c: data.conflictsOpened, cl: data.conflictsClosed }), true);
  await bkServiceChanged();
}
async function rcResolve(id, action) {
  const note = ($('rcNote-' + id) && $('rcNote-' + id).value) || '';
  const body = { action, note };
  if (action === 'rebook') {
    const sel = $('rcSlot-' + id);
    if (!sel || !sel.value) return msg('rcMsg', tr('rcSlotRequired'), false);
    body.startsAt = sel.value;
  }
  const { data } = await api(`/api/tenants/${tenantId}/reconciliation/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify(body) });
  if (data && data.error) return msg('rcMsg', data.error, false);
  msg('rcMsg', tr('rcDone'), true);
  await bkServiceChanged();
}

async function bkAddResource() {
  const name = $('bkResNameIn').value.trim();
  if (!name) return msg('bkSetupMsg', tr('bkResRequired'), false);
  const { data } = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/resources`, { method: 'POST', body: JSON.stringify({ name }) });
  if (data && data.error) return msg('bkSetupMsg', data.error, false);
  $('bkResNameIn').value = '';
  await bkServiceChanged();
}
async function bkToggleResource(id2, on) {
  const { data } = await api(`/api/tenants/${tenantId}/services/resources/${encodeURIComponent(id2)}`, { method: 'POST', body: JSON.stringify({ active: on === '1' }) });
  if (data && data.error) return msg('bkSetupMsg', data.error, false);
  if (on === '0' && data && data.affectedFutureBookings > 0)
    msg('bkSetupMsg', tr('bkResDeactWarn', { n: data.affectedFutureBookings }), false);
  await bkServiceChanged();
}
function renderBkSlots() {
  const el = $('bkSlots');
  if (!bkSetup) { el.innerHTML = `<p class="mut">${tr('bkNoService')}</p>`; return; }
  if (!bkSetup.timezoneConfirmed) { el.innerHTML = `<p class="mut">${tr('bkTzShort')}</p>`; return; }
  if (!bkSlots.length) { el.innerHTML = `<p class="mut">${tr('bkSlotsEmpty')}</p>`; return; }
  const byDay = {};
  for (const s of bkSlots) {
    const day = new Intl.DateTimeFormat(hdRoot.lang === 'en' ? 'en-GB' : 'ar-EG', { timeZone: bkSetup.timezone, weekday: 'long', day: 'numeric', month: 'short' }).format(new Date(s.startsAt));
    (byDay[day] = byDay[day] || []).push(s);
  }
  el.innerHTML = Object.entries(byDay).slice(0, 14).map(([day, ss]) =>
    `<div class="m6"><b class="fs13">${day}</b><div class="row wrap bkChips">${ss.map((s) =>
      `<button class="ghost" data-action="bkPickSlot" data-start="${esc(s.startsAt)}">${new Intl.DateTimeFormat(hdRoot.lang === 'en' ? 'en-GB' : 'ar-EG', { timeZone: bkSetup.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(s.startsAt))}${s.remaining > 1 ? ` <span class="pill">${tr('bkRemaining', { n: s.remaining })}</span>` : ''}</button>`).join('')}</div></div>`).join('');
}
function bkResName(rid) { const r = bkResources.find((x) => x.id === rid); return r ? r.name : ''; }
function bkScopePill(rid) {
  if (!bkResources.length) return '';
  return ` <span class="pill"><bdi>${esc(rid ? bkResName(rid) : tr('bkScopeAll'))}</bdi></span>`;
}
function bkRenderScopeSelects() {
  const opts = `<option value="">${tr('bkScopeAll')}</option>`
    + bkResources.map((r) => `<option value="${esc(r.id)}"><bdi>${esc(r.name)}</bdi></option>`).join('');
  for (const [fld, sel] of [['bkAvResFld', 'bkAvRes'], ['bkBoResFld', 'bkBoRes']]) {
    $(fld).classList.toggle('hidden', !bkResources.length);
    const cur = $(sel).value;
    $(sel).innerHTML = opts;
    if (cur && bkResources.some((r) => r.id === cur)) $(sel).value = cur;
  }
}
function bkRenderResPicker() {
  const act = bkResources.filter((r) => r.active);
  $('bkResFld').classList.toggle('hidden', !act.length);
  $('bkResSel').innerHTML = `<option value="">${tr('bkResAuto')}</option>`
    + act.map((r) => `<option value="${esc(r.id)}"><bdi>${esc(r.name)}</bdi></option>`).join('');
}
function bkPickSlot(start) {
  bkPicked = start;
  $('bkBookForm').classList.remove('hidden');
  bkRenderResPicker();
  $('bkPicked').textContent = bkFmtT(start, bkSetup && bkSetup.timezone);
}
async function bkConfirmTz() {
  const { data } = await api(`/api/tenants/${tenantId}/timezone`, { method: 'POST', body: JSON.stringify({ timezone: $('bkTzSel').value }) });
  if (data && data.error) return msg('bkTzMsg', data.error, false);
  msg('bkTzMsg', tr('bkTzDone'), true);
  await bkServiceChanged();
}
async function bkSaveWindows(windows, resourceId = null) {
  const { data } = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/availability`, { method: 'POST', body: JSON.stringify({ windows, resourceId }) });
  if (data && data.error) return msg('bkSetupMsg', data.error, false);
  bkSetup.windows = data.windows;
  const sl = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/slots`);
  bkSlots = (sl.data && sl.data.slots) || [];
  renderBkAll();
}
async function bkAddWindow() {
  const scope = $('bkAvRes').value || null;
  const w = { weekday: Number($('bkAvDay').value), startMin: bkMin($('bkAvFrom').value), endMin: bkMin($('bkAvTo').value) };
  const rows = (bkSetup ? bkSetup.windows : []).filter((x) => (x.resourceId || null) === scope);
  await bkSaveWindows([...rows, w], scope);
}
async function bkDelWindow(i) {
  const all = bkSetup ? bkSetup.windows : [];
  const victim = all[i];
  if (!victim) return;
  const scope = victim.resourceId || null;
  const rows = all.filter((x, j) => (x.resourceId || null) === scope && j !== i);
  await bkSaveWindows(rows.map(({ weekday, startMin, endMin }) => ({ weekday, startMin, endMin })), scope);
}
async function bkAddBlackout() {
  const f = $('bkBoFrom').value, t = $('bkBoTo').value;
  if (!f || !t) return msg('bkSetupMsg', tr('bkBoRequired'), false);
  // القيم الخام بلا إزاحة — الخادم يفسرها بتوقيت التاجر المؤكد لا بتوقيت الجهاز
  const { data } = await api(`/api/tenants/${tenantId}/services/${bkServiceId}/blackouts`, { method: 'POST', body: JSON.stringify({ startsAt: f, endsAt: t, reason: $('bkBoWhy').value, resourceId: $('bkBoRes').value || undefined }) });
  if (data && data.error) return msg('bkSetupMsg', data.error, false);
  $('bkBoFrom').value = ''; $('bkBoTo').value = ''; $('bkBoWhy').value = '';
  await bkServiceChanged();
}
async function bkToggleBlackout(id, active) {
  const { data } = await api(`/api/tenants/${tenantId}/services/blackouts/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ active }) });
  if (data && data.error) return msg('bkSetupMsg', data.error, false);
  await bkServiceChanged();
}
async function bkCreate() {
  if (!bkPicked) return;
  const body = { productId: bkServiceId, customerName: $('bkName').value, phone: $('bkPhone').value, startsAt: bkPicked,
    resourceId: $('bkResSel').value || undefined, externalEventId: 'bk-ui-' + Date.now() };
  const { data } = await api(`/api/tenants/${tenantId}/bookings`, { method: 'POST', body: JSON.stringify(body) });
  if (data && data.error) return msg('bkMsg', data.error, false);
  msg('bkMsg', tr('bkCreated'), true);
  $('bkName').value = ''; $('bkPhone').value = ''; bkPicked = null;
  $('bkBookForm').classList.add('hidden');
  await bkServiceChanged();
}
async function bkAct(id, act) {
  const reason = act === 'cancel' ? (prompt(tr('bkCancelWhy')) || '') : '';
  if (act === 'cancel' && reason === null) return;
  const { data } = await api(`/api/tenants/${tenantId}/bookings/${encodeURIComponent(id)}/${act}`, { method: 'POST', body: JSON.stringify({ reason }) });
  if (data && data.error) return msg('bkMsg', data.error, false);
  await bkServiceChanged();
}
function renderBkList() {
  const el = $('bkList');
  if (!bkBookings.length) { el.innerHTML = `<p class="mut">${tr('bkListEmpty')}</p>`; return; }
  const stPill = { pending_confirm: ['warn', tr('bkStPending')], confirmed: ['ok', tr('bkStConfirmed')], completed: ['', tr('bkStCompleted')], no_show: ['', tr('bkStNoShow')], canceled: ['danger', tr('bkStCanceled')] };
  el.innerHTML = bkBookings.map((b) => {
    const [cls, lbl] = stPill[b.status] || ['', b.status];
    const acts = b.status === 'pending_confirm'
      ? `<button class="ghost w90" data-action="bkAct" data-id="${esc(b.id)}" data-act="confirm">${tr('bkActConfirm')}</button><button class="ghost w90" data-action="bkAct" data-id="${esc(b.id)}" data-act="cancel">${tr('bkActCancel')}</button>`
      : b.status === 'confirmed'
        ? `<button class="ghost w90" data-action="bkAct" data-id="${esc(b.id)}" data-act="complete">${tr('bkActComplete')}</button><button class="ghost w90" data-action="bkAct" data-id="${esc(b.id)}" data-act="no-show">${tr('bkActNoShow')}</button><button class="ghost w90" data-action="bkAct" data-id="${esc(b.id)}" data-act="cancel">${tr('bkActCancel')}</button>`
        : '';
    return `<div class="row m6c"><span><bdi><b>${esc(b.customerName)}</b></bdi> · ${esc(b.serviceTitle)}${b.resourceName ? ` · <bdi>${esc(b.resourceName)}</bdi>` : ''} · ${bkFmtT(b.startsAt, bkSetup ? bkSetup.timezone : 'Africa/Cairo')} <span class="pill ${cls}">${lbl}</span>${b.cancelReason ? ` <span class="mut fs12"><bdi>${esc(b.cancelReason)}</bdi></span>` : ''}</span><span class="row bkActs">${acts}</span></div>`;
  }).join('');
}
function renderOvComments() {
  const el = $('ovCommentsList'); if (!el) return;
  el.innerHTML = commentsData.slice(0, 5).map((c) =>
    `<div class="row m6p"><span><bdi>${esc(c.commenterName)}</bdi></span><span class="mut"><bdi>${esc(c.body)}</bdi></span></div>`).join('')
    || `<p class="mut">${tr('cmOv')}</p>`;
}
async function simulateComment() {
  const auth=authGen,tenant=tenantId;
  const n = commentsData.length + 1;
  const { data } = await api(`/api/tenants/${tenantId}/comments/simulate`, { method: 'POST', body: JSON.stringify({
    postRef: tr('cmSimPost'), commenterName: `${tr('cmSimCommenter')} ${n}`, body: tr('cmSimBody'), eventId: 'cm-sim-' + Date.now() }) });
  if(auth!==authGen||tenant!==tenantId)return;
  if (data && data.error) return msg('cmMsg', data.error, false);
  msg('cmMsg', tr('cmSimDone'), true);
  await loadComments();
}
async function reviewCommentApproval(cid,rid){const auth=authGen,tenant=tenantId,key=cid+':'+rid;if(!commentReplyUncertain.has(key))return;commentApprovalReviewed.delete(key);renderComments(true);const loaded=await loadComments(true);if(auth!==authGen||tenant!==tenantId||loaded!==true)return;const reply=commentsData.find(c=>c.id===cid)?.replies?.find(r=>r.id===rid);if(reply?.status==='posted'){commentReplyUncertain.delete(key);localizedMsg('cmMsg','cmApprovalObserved',true);}else if(reply?.status==='draft'&&!reply.superseded){commentApprovalReviewed.add(key);renderComments(true);localizedMsg('cmMsg','cmApprovalReviewReady',false);}else localizedMsg('cmMsg','cmReplyChanged',false);}
function retryReviewedCommentApproval(cid,rid){const key=cid+':'+rid;if(!commentReplyUncertain.has(key)||!commentApprovalReviewed.has(key)||commentReplyPending.has(key))return;commentApprovalReviewed.delete(key);commentReplyUncertain.delete(key);return postCommentReply(cid,rid);}
function startNewCommentReply(cid){if(!commentReplyUncertain.has(cid)||commentReplyPending.has(cid))return;commentReplyUncertain.delete(cid);const ta=document.getElementById('cm-reply-'+CSS.escape(cid));if(ta)ta.value='';localizedMsg('cmMsg','cmReplyNewIntent',true);renderComments(true);}
function commentReplyFeedback(status){return status===400?'cmReplyInvalid':status===403?'cmReplyForbidden':status===404||status===409?'cmReplyChanged':'cmReplyUnknown';}
async function draftCommentReply(cid) {
 if(commentReplyPending.has(cid)||commentReplyUncertain.has(cid))return;
 const auth=authGen,tenant=tenantId,ta=document.getElementById('cm-reply-'+CSS.escape(cid)),body=ta?ta.value.trim():'';
 if(!body)return localizedMsg('cmMsg','cmReplyRequired',false);
 const pending={};commentReplyPending.set(cid,pending);
 try{const r=await api(`/api/tenants/${tenant}/comments/${encodeURIComponent(cid)}/replies`,{method:'POST',body:JSON.stringify({body,replyKind:document.getElementById('cm-kind-'+cid)?.value||'public'})});
 if(auth!==authGen||tenant!==tenantId)return;
 const valid=r.status===201&&r.data?.reply&&/^crp_[A-Za-z0-9_-]+$/.test(r.data.reply.id)&&r.data.reply.status==='draft'&&typeof r.data.reply.createdAt==='string'&&Number.isFinite(Date.parse(r.data.reply.createdAt));
 if(!valid){if(r.status===0||r.status>=500||r.status>=200&&r.status<300){commentReplyUncertain.add(cid);renderComments(true);}return localizedMsg('cmMsg',commentReplyFeedback(r.status),false);}
 if(ta?.isConnected&&ta.value.trim()===body)ta.value='';localizedMsg('cmMsg','cmDraftDone',true);const refreshed=await loadComments(true);if(auth===authGen&&tenant===tenantId&&refreshed===false)localizedMsg('cmMsg','cmDraftSavedRefreshFailed',false);
 }finally{if(commentReplyPending.get(cid)===pending)commentReplyPending.delete(cid);}
}
async function postCommentReply(cid,rid){
 const key=cid+':'+rid;if(commentReplyPending.has(key)||commentReplyUncertain.has(key))return;
 const auth=authGen,tenant=tenantId;const pending={};commentReplyPending.set(key,pending);
 try{const r=await api(`/api/tenants/${tenant}/comments/${encodeURIComponent(cid)}/replies/${encodeURIComponent(rid)}/post`,{method:'POST'});if(auth!==authGen||tenant!==tenantId)return;
 if(r.status!==200||r.data?.posted!==true||r.data?.simulated!==true){if(r.status===0||r.status>=500||r.status>=200&&r.status<300){commentReplyUncertain.add(key);commentApprovalReviewed.delete(key);renderComments(true);}return localizedMsg('cmMsg',commentReplyFeedback(r.status),false);}
 localizedMsg('cmMsg','cmPostDone',true);const refreshed=await loadComments(true);if(auth===authGen&&tenant===tenantId&&refreshed===false)localizedMsg('cmMsg','cmPostSavedRefreshFailed',false);
 }finally{if(commentReplyPending.get(key)===pending)commentReplyPending.delete(key);}
}
// جيل المحادثة (مراجعة 144): عدّاد رتيب يزيد عند كل تبديل محادثة. أفعال المساعد
// تلتقطه قبل await؛ الاستجابة المتأخرة (نجاحًا أو خطأً) لا تكتب حالة ولا تعيد
// تحميل قوائم إن تبدلت المحادثة أثناء الطلب — المقارنة بالمساواة تفوت دورات أ←ب←أ.
let convGen = 0;
function conversationContext(cid=openConv){return{cid,gen:convGen,auth:authGen,tenant:tenantId};}
function conversationCurrent(ctx){return ctx.cid===openConv&&ctx.gen===convGen&&ctx.auth===authGen&&ctx.tenant===tenantId;}

let assigneeCache={tenant:null,list:[]};
async function renderAssignSelect(active,cid){const ctx=conversationContext(cid),en=hdRoot.lang==='en',tb=$('threadToolbar');if(!tb||!active)return;
 if(assigneeCache.tenant!==tenantId){const r=await api(`/api/tenants/${tenantId}/inbox/assignees`);if(!conversationCurrent(ctx))return;assigneeCache={tenant:tenantId,list:r.status===200?(r.data.assignees||[]):[]};}
 if(!conversationCurrent(ctx)||tb.querySelector('.assignWrap'))return;
 const w=document.createElement('label');w.className='assignWrap small';w.textContent=en?'Assigned to: ':'مسؤول المحادثة: ';
 const sel=document.createElement('select');sel.className='assignSel';const none=document.createElement('option');none.value='';none.textContent=en?'Unassigned':'غير معيّنة';sel.appendChild(none);
 for(const a of assigneeCache.list){const o=document.createElement('option');o.value=a.userId;o.textContent=a.label;sel.appendChild(o);}
 sel.value=active.assignedTo||'';w.appendChild(sel);tb.appendChild(w);
 sel.addEventListener('change',async()=>{const res=await api(`/api/tenants/${ctx.tenant}/inbox/conversations/${ctx.cid}/assign`,{method:'POST',body:JSON.stringify({assignedTo:sel.value||null})});if(!conversationCurrent(ctx))return;if(res.status!==200){msg('inMsg',res.data.error||tr('errGeneric'),false);sel.value=active.assignedTo||'';return;}active.assignedTo=sel.value||null;msg('inMsg',en?'Assigned locally. No message sent.':'اتعيّنت محليًا، ولا رسالة اتبعتت.',true);});
}
async function renderQuickReplies(cid){const ctx=conversationContext(cid),en=hdRoot.lang==='en',tb=$('threadToolbar');if(!tb)return;
 const r=await api(`/api/tenants/${tenantId}/quick-replies`);if(!conversationCurrent(ctx)||tb.querySelector('.qrWrap'))return;
 const list=r.status===200?(r.data.quickReplies||[]):[];
 const w=document.createElement('div');w.className='qrWrap';const h=document.createElement('p');h.className='mut small';h.textContent=en?'Quick replies (click to copy, nothing is sent):':'ردود سريعة (اضغط للنسخ، مفيش حاجة بتتبعت):';w.appendChild(h);
 const row=document.createElement('div');row.className='row wrap';w.appendChild(row);
 const draw=()=>{row.replaceChildren();for(const q of list){const b=document.createElement('button');b.type='button';b.className='ghost qrChip';b.textContent=q.title;b.title=q.body;
  b.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(q.body);msg('inMsg',en?'Copied. Paste it in the real chat. Nothing was sent.':'اتنسخ. الصقه في المحادثة الحقيقية. مفيش رسالة اتبعتت.',true);}catch{msg('inMsg',q.body,true);}});
  const x=document.createElement('button');x.type='button';x.className='ghost qrDel';x.textContent='×';x.setAttribute('aria-label',en?'Delete reply':'احذف الرد');
  x.addEventListener('click',async()=>{const d=await api(`/api/tenants/${ctx.tenant}/quick-replies/${q.id}`,{method:'DELETE'});if(!conversationCurrent(ctx))return;if(d.status===200){list.splice(list.indexOf(q),1);draw();}else msg('inMsg',d.data.error||tr('errGeneric'),false);});
  const pair=document.createElement('span');pair.className='qrPair';pair.append(b,x);row.appendChild(pair);}
  if(!list.length){const e=document.createElement('span');e.className='mut small';e.textContent=en?'No saved replies yet.':'لسه مفيش ردود محفوظة.';row.appendChild(e);}};
 draw();
 const det=document.createElement('details');const sm=document.createElement('summary');sm.textContent=en?'Add a quick reply':'ضيف رد سريع';det.appendChild(sm);
 const ti=document.createElement('input');ti.maxLength=60;ti.placeholder=en?'Title':'العنوان';const bo=document.createElement('textarea');bo.maxLength=1000;bo.placeholder=en?'Reply text':'نص الرد';
 const add=document.createElement('button');add.type='button';add.textContent=en?'Save reply':'احفظ الرد';
 add.addEventListener('click',async()=>{const d=await api(`/api/tenants/${ctx.tenant}/quick-replies`,{method:'POST',body:JSON.stringify({title:ti.value,body:bo.value})});if(!conversationCurrent(ctx))return;if(d.status===201){list.push({id:d.data.id,title:d.data.title,body:d.data.body});ti.value='';bo.value='';draw();msg('inMsg',en?'Saved. Not sent to anyone.':'اتحفظ. مش متبعت لحد.',true);}else msg('inMsg',d.data.error||tr('errGeneric'),false);});
 det.append(ti,bo,add);w.appendChild(det);tb.appendChild(w);
}
async function toggleConversationState(){const ctx=conversationContext(),row=lastConvRows.find(c=>c.id===ctx.cid);if(!row)return;const res=await api(`/api/tenants/${ctx.tenant}/inbox/conversations/${ctx.cid}/state`,{method:'POST',body:JSON.stringify({expectedStatus:row.status,status:row.status==='resolved'?'open':'resolved'})});if(!conversationCurrent(ctx))return;if(res.status!==200)return msg('inMsg',res.data.error||tr('errGeneric'),false);await loadConversations();if(conversationCurrent(ctx))await openConversation(ctx.cid);}
async function saveConversationNote(){const ctx=conversationContext();if(!ctx.cid)return;const res=await api(`/api/tenants/${ctx.tenant}/inbox/conversations/${ctx.cid}/notes`,{method:'POST',body:JSON.stringify({body:$('conversationNote').value})});if(!conversationCurrent(ctx))return;$('conversationNoteStatus').textContent=res.status===200?(hdRoot.lang==='en'?'Saved internally. No external message.':'اتحفظت داخليًا، لا رسالة خارجية.'):res.data.error||tr('errGeneric');if(res.status===200){$('conversationNote').value='';await openConversation(ctx.cid);}}
async function openConversation(cid) {
  const prev = openConv;
  openConv = cid;
  renderConvs();$('internalNoteComposer').hidden=true;$('threadToolbar').replaceChildren();
  // التنقل لمحادثة أخرى يمسح حالة المساعد العابرة (مراجعة 142) — تحديث نفس
  // المحادثة (مثلًا بعد اقتراح رد) لا يمسح رسالته التي وُضعت للتو.
  convGen++;const ctx=conversationContext(cid);lastInfRuns=null;$('msgList').innerHTML='';
  if(prev!==cid){msg('inMsg','',true);$('conversationNote').value='';$('conversationNoteStatus').textContent='';}
  const { status,data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${cid}/messages`);
  if(!conversationCurrent(ctx))return;if(status!==200){msg('inMsg',data.error||tr('errGeneric'),false);return;}
  const active=lastConvRows.find(c=>c.id===cid);$('threadToolbar').innerHTML=`<h3>${esc(active?.customerName||(hdRoot.lang==='en'?'Conversation':'محادثة'))}</h3><button class="ghost" data-action="toggleConversationState">${hdRoot.lang==='en'?(active?.status==='resolved'?'Reopen locally':'Close locally'):(active?.status==='resolved'?'افتح المحادثة محليًا':'اقفل المحادثة محليًا')}</button><p class="mut small">${hdRoot.lang==='en'?'Closing only organizes your inbox. It does not reply. A new customer message reopens the conversation.':'القفل تنظيم داخلي، لا يعني الرد على العميل. رسالة عميل جديدة تفتح المحادثة تلقائيًا.'}</p>`;$('internalNoteComposer').hidden=false;renderAssignSelect(active,cid).catch(()=>{});renderQuickReplies(cid).catch(()=>{});
  $('msgList').innerHTML = (data.messages || []).map((m) =>
    `<div class="msgBox ${m.direction==='note'?'internalNoteBubble':m.direction==='outbound'?'merchantBubble':'customerBubble'}"><small>${hdRoot.lang==='en'?(m.direction==='note'?'Internal note, not sent':m.direction==='outbound'?'Recorded outbound message':'Inbound message'):(m.direction==='note'?'ملاحظة داخلية، لم تُرسل':m.direction==='outbound'?'رسالة صادرة مسجلة':'رسالة واردة')}</small><div>${esc(m.body)}</div></div>
     ${m.suggestion ? `<div class="nabihReplyDraft mt6"><img src="/brand/nabih-mascot.png" alt=""><div><b>${tr('inboxSuggMock')}</b>: ${esc(m.suggestion)}</div></div>` : ''}`
  ).join('') + `<div class="convActions"><button data-action="suggestReply">${tr('convSuggBtn')}</button>
  <button data-action="salesAssist">${tr('convSalesBtn')}</button>
  <button data-action="bookingAssist">${tr('convBookingBtn')}</button>
  <button data-action="runInference">${tr('infRunBtn')}</button></div>
  <div class="mut small convActionsNote">${tr('convActionsNote')}</div>
  <div id="infList"></div>
  <div id="quoteList"></div><div id="offerList"></div><div id="localSalesStatus"></div>`;
  for(const load of [loadSalesQuotes,loadBookingOffers,loadLocalSalesStatus,loadInferenceRuns]){if(!conversationCurrent(ctx))return;await load(cid);}
}

// مسودات الاستدلال المنظم (121/141): فعل مُتحقق موسوم mock — مسودة داخلية للتاجر
// فقط؛ لا يُرسل ولا ينشئ أوردرًا ولا حجزًا. الشحن assistant-reply بمفتاح حتمي لكل
// رسالة زناد: إعادة الضغط على نفس الرسالة تعيد النتيجة بلا خصم مضاعف.
let lastInfRuns = null;
async function loadInferenceRuns(cid) {
  const ctx=conversationContext(cid),el=$('infList');
  if(!el||!conversationCurrent(ctx))return;
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${cid}/inference-runs`);
  if(!conversationCurrent(ctx)||el!==$('infList'))return;
  if (status !== 200 || !Array.isArray(data.runs)) { el.innerHTML = ''; lastInfRuns = null; return; }
  lastInfRuns = data.runs;
  renderInferenceRuns();
}
function renderInferenceRuns() {
  const el = $('infList');
  if (!el) return;
  if (!lastInfRuns) { el.innerHTML = ''; return; }
  const ACT = { reply: 'infActReply', quote_draft: 'infActQuote', booking_offer: 'infActBooking', escalate: 'infActEscalate' };
  el.innerHTML = lastInfRuns.length
    ? `<h3>${tr('infTitle')}</h3>` + lastInfRuns.map((r) => {
        const prod = r.payload && r.payload.productId ? (lastProducts || []).find((pp) => pp.id === r.payload.productId) : null;
        const payloadLine = r.action === 'quote_draft' && prod
          ? `<div class="mut small">${tr('infQuoteLine', { qty: Number(r.payload.qty || 1), title: prod.title, price: tr('amountEGP', { n: Number(r.payload.unitPrice ?? prod.price) }) })}</div>` : '';
        const bookingLine = r.action === 'booking_offer' && prod
          ? `<div class="mut small">${tr('infBookingLine', { title: prod.title })}</div>` : '';
        const reasonLine = r.action === 'escalate'
          ? `<div class="mut small">${tr(r.guardResult ? 'infGuard' : 'infEscalated')}</div>` : '';
        const body = r.deliverable === false
          ? `<div class="mut small">${tr('infUndeliverable')}</div>`
          : (r.replyText ? `<div class="prewrap">${esc(r.replyText)}</div>` : '');
        // الزر يعتمد على الحمولة لا على كاش المنتجات (مراجعة 145/146): كاش قديم
        // لا يخفي زرًّا صالحًا حتى إعادة التحميل — التحقق الطازج في infToOrder/infToBooking.
        const usable = r.deliverable !== false && r.payload && r.payload.productId;
        const useBtn = usable && r.action === 'quote_draft'
          ? `<button data-action="infToOrder" data-idx="${lastInfRuns.indexOf(r)}">${tr('infToOrderBtn')}</button>` : '';
        const bookBtn = usable && r.action === 'booking_offer'
          ? `<button data-action="infToBooking" data-idx="${lastInfRuns.indexOf(r)}">${tr('infToBookingBtn')}</button>` : '';
        return `<div class="msgBox"><span class="pill">${esc(tr(ACT[r.action] || 'infActReply'))}</span>${r.mock ? ` <span class="mut">${tr('tagMock')}</span>` : ''}
          ${body}${payloadLine}${bookingLine}${reasonLine}
          <div class="mut small">${esc(r.provider)} · ${esc(new Date(r.createdAt).toLocaleString(dtLocale()))} · ${tr('infDraftOnly')}</div>${useBtn}${bookBtn}</div>`;
      }).join('')
    : '';
}
// تحقيق المسودة (مراجعة 142/جولة 145): المسودة تملأ نموذج الأوردر/الحجز اليدوي
// — لا إعادة إدخال، والمسار الحتمي (ملخص الخادم/محرك الخانات والبوابات) هو من
// يحسب ويتحقق؛ المسودة لا تنشئ أوردرًا ولا حجزًا بنفسها أبدًا.
async function infToOrder(idx) {
  const ctx=conversationContext();
  const r = lastInfRuns && lastInfRuns[idx];
  if (!r || r.action !== 'quote_draft' || !r.payload || !r.payload.productId) return;
  const conv = lastConvRows.find((c) => c.id === openConv);
  showView('orders');
  await loadProducts();
  if(!conversationCurrent(ctx))return;
  if (!(lastProducts || []).some((pp) => pp.id === r.payload.productId)) {
    return msg('oMsg', tr('infProductGone'), false);
  }
  // ملخص قديم لأوردر آخر لا يبقى معروضًا بعد التعبئة (مراجعة 145/146) — يُحسب من جديد
  $('oSummary').innerHTML = ''; lastSummary = null; lastSummaryInputs = null;
  $('oProduct').value = r.payload.productId;
  $('oQty').value = Number(r.payload.qty) || 1;
  if (conv && conv.customerName) $('oName').value = conv.customerName;
  msg('oMsg', tr('infPrefilledOrder'), true);
}
async function infToBooking(idx) {
  const ctx=conversationContext();
  const r = lastInfRuns && lastInfRuns[idx];
  if (!r || r.action !== 'booking_offer' || !r.payload || !r.payload.productId) return;
  const conv = lastConvRows.find((c) => c.id === openConv);
  showView('bookings');
  await loadBookingsView();
  if(!conversationCurrent(ctx))return;
  if (!bkServices.some((s) => s.id === r.payload.productId)) {
    return msg('bkSetupMsg', tr('infProductGone'), false);
  }
  $('bkServiceSel').value = r.payload.productId;
  await bkServiceChanged();
  if(!conversationCurrent(ctx))return;
  if (conv && conv.customerName) $('bkName').value = conv.customerName;
  msg('bkSetupMsg', tr('infPrefilledBooking'), true);
}
async function runInference() {
  if (!openConv) return;
  const ctx=conversationContext();
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${openConv}/infer`, { method: 'POST', body: '{}' });
  if(!conversationCurrent(ctx))return;
  if (status !== 200) return msg('inMsg', data.error || tr('errGeneric'), false);
  if (data.balance !== undefined) refreshBalance();
  msg('inMsg', tr(data.replayed ? 'infReplayed' : (data.run && data.run.mock ? 'infDoneMock' : 'infDone')), true);
  await loadInferenceRuns(openConv);
}
// مسودات العروض (056/058): عرض للتاجر فقط — ليست أوردرًا ولا خصم مخزون ولا حجز سعر (مراجعة 36)
// أسماء حقول النقص بالعربية — المفاتيح الإنجليزية داخلية لا تُعرض (مراجعة 38)
const QUOTE_FIELDS = { governorate: 'qfGov', phone: 'qfPhone', address_details: 'qfAddress', customer_name: 'qfName', payment_method: 'qfPayment', qty: 'qfQty', city: 'qfCity' };
// جولة 149: الحقول المجمعة من المحادثة — مقترحات موسومة غير مؤكدة (قارئ حتمي
// mock)، تُعرض مُهربة مع حالتها الصريحة حتى تأكيد العميل؛ ادعاء الدفع تحذير أحمر
const QC_LABELS = { customerName: 'qfName', phone: 'qfPhone', governorate: 'qfGov', addressDetails: 'qfAddress', paymentMethod: 'qfPayment' };
const QC_PM = { vodafone_cash: 'qcPmVodafone', instapay: 'qcPmInstapay', cod: 'qcPmCod' };
function renderCollected(q) {
  const col = q.collected;
  if (!col || typeof col !== 'object' || Array.isArray(col)) return '';
  const bits = Object.keys(QC_LABELS).filter((k) => col[k]).map((k) =>
    `${esc(tr(QC_LABELS[k]))}: ${esc(k === 'paymentMethod' ? tr(QC_PM[col[k]] || 'qcPmOther') : String(col[k]))}`);
  if (!bits.length && !col.paymentClaim) return '';
  return (bits.length ? `<div class="mut small qcCollected">${tr('qcCollected')}${bits.join(tr('listSep'))}</div>` : '') +
    (col.paymentClaim ? `<div class="msg err small qcPayClaim">${tr('qcPayClaim')}</div>` : '');
}
async function loadSalesQuotes(cid) {
  const ctx=conversationContext(cid),el=$('quoteList');
  if(!el||!conversationCurrent(ctx))return;
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${cid}/sales-quotes`);
  if(!conversationCurrent(ctx)||el!==$('quoteList'))return;
  if (status !== 200 || data.canPrepare !== undefined && typeof data.canPrepare !== 'boolean') { el.innerHTML = ''; return; }
  const canPrep = data.canPrepare === true;
  const ST = { open: 'qstOpen', superseded: 'qstSuperseded', cancelled: 'qstCancelled' };
  el.innerHTML = (data.quotes || []).map((q) =>
    `<div class="msgBox"><div>${tr('qdDraft')}${q.mock || q.source === 'sales-assist-mock' ? ' ' + tr('tagMock') : ''}: ${esc(numOrQ(q.qty))} × ${tr('amountEGP', { n: numOrQ(q.unitPrice) })}` +
      `${q.shipping != null ? tr('qdShip', { amount: tr('amountEGP', { n: numOrQ(q.shipping) }) }) : ''}${q.total != null ? tr('qdTotal', { amount: tr('amountEGP', { n: numOrQ(q.total) }) }) : ''}
     <span class="pill">${esc(ST[q.status] ? tr(ST[q.status]) : q.status)}</span></div>
     ${q.order ? `<div class="mut small qpOrderLinked">${tr('qpOrderLinked', { id: esc(q.order.id), status: esc(OSTATUS[q.order.status] ? tr(OSTATUS[q.order.status]) : q.order.status) })}</div>` : ''}
     ${q.status === 'open' && canPrep ? `<button class="ghost" data-action="prepareLocalSales" data-id="${esc(q.id)}">${tr('qpPrepareBtn')}</button>` : ''}
     ${(q.missingFields || []).length ? `<div class="mut small">${tr('qdMissing', { fields: q.missingFields.map((f) => esc(QUOTE_FIELDS[f] ? tr(QUOTE_FIELDS[f]) : f)).join(tr('listSep')) })}</div>` : ''}
     ${renderCollected(q)}
     <div class="mut small">${tr('qdFooter', { ts: new Date(q.createdAt).toLocaleString(dtLocale()) })}</div></div>`
  ).join('');
}
// عروض خانات الحجز (084/116): لقطات حتمية موسومة — ليست حجوزًا ولا حجز سعة
// عرض الواجهة يدمج خانات اللحظة نفسها عبر الموارد بسعة صادقة (مراجعة 116: خانات متطابقة
// بلا هوية مسرب تضلل)؛ الربط بالمورد يبقى محفوظًا في لقطة العرض المخزنة ومسار التحويل
const dedupeOfferSlots = (slots) => {
  const map = new Map();
  for (const sl of slots || []) {
    const cur = map.get(sl.startsAt);
    if (cur) cur.remaining += sl.remaining || 1; else map.set(sl.startsAt, { startsAt: sl.startsAt, remaining: sl.remaining || 1 });
  }
  return [...map.values()];
};
async function loadBookingOffers(cid) {
  const ctx=conversationContext(cid),el=$('offerList');
  if(!el||!conversationCurrent(ctx))return;
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${cid}/booking-offers`);
  if(!conversationCurrent(ctx)||el!==$('offerList'))return;
  if (status !== 200 || typeof data.timezone !== 'string') { el.innerHTML = ''; return; }
  const ST = { open: 'qstOpen', superseded: 'qstSuperseded', cancelled: 'qstCancelled' };
  const BST = { pending_confirm: 'bkStPending', confirmed: 'bkStConfirmed', completed: 'bkStCompleted', no_show: 'bkStNoShow', canceled: 'bkStCanceled' };
  const fmt = (iso) => new Intl.DateTimeFormat(hdRoot.lang === 'en' ? 'en-GB' : 'ar-EG', { timeZone: data.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }).format(new Date(iso));
  el.innerHTML = (data.offers || []).map((o) =>
    `<div class="msgBox" data-offer-id="${esc(o.id)}"><div>${tr('boOffer')}${o.mock || o.source === 'booking-assist-mock' ? ' ' + tr('tagMock') : ''}: <bdi>${esc(o.title)}</bdi>
     <span class="pill">${esc(ST[o.status] ? tr(ST[o.status]) : o.status)}</span></div>
     ${(o.slots || []).length ? `<div class="mut small">${tr('boSlots')}</div><div class="boSlots">${dedupeOfferSlots(o.slots).map((sl) => `<span class="pill boSlot" data-start="${esc(sl.startsAt)}">${esc(fmt(sl.startsAt))}${sl.remaining > 1 ? ` · ${tr('bkRemaining', { n: sl.remaining })}` : ''}</span>`).join('')}</div>` : ''}
     ${o.booking ? `<div class="mut small boBookingLinked">${tr('boBookingLinked', { id: esc(o.booking.id), status: esc(BST[o.booking.status] ? tr(BST[o.booking.status]) : o.booking.status) })}</div>` : ''}
     ${(o.missingFields || []).length ? `<div class="mut small">${tr('qdMissing', { fields: o.missingFields.map((f) => esc(QUOTE_FIELDS[f] ? tr(QUOTE_FIELDS[f]) : f)).join(tr('listSep')) })}</div>` : ''}
     <div class="mut small">${tr('boFooter', { ts: new Date(o.createdAt).toLocaleString(dtLocale()) })}</div></div>`
  ).join('');
}
async function bookingAssist() {
  if (!openConv) return;
  const ctx=conversationContext();
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${openConv}/booking-assist`, { method: 'POST', body: '{}' });
  if(!conversationCurrent(ctx))return;
  if (status !== 200) return msg('inMsg', data.error || tr('errGeneric'), false);
  // جولة 152: نتيجة إغلاق الحجز (محاكاة محوّل موسومة) تتقدم رسالة العرض العامة
  const CLB = { catalog_ambiguous: 'catalogAmbiguous', booking_created: 'clbCreated', booked: 'clbBooked', blocked_payment_claim: 'clPayClaim', create_failed: 'clFailed', awaiting_booking_confirm: 'clbAwaiting', awaiting_phone: 'clbPhone', awaiting_slot_choice: 'clbSlot', offer_changed_represented: 'clbChanged', terms_changed_represented: 'clbTerms', details_changed_represented: 'clbDetails', presentation_declined: 'clbDeclined', not_simulation_channel: 'clNotSim' };
  const cl = data.closing;
  if (cl && cl.stage === 'catalog_ambiguous') { $('inMsg').textContent = tr('catalogAmbiguous'); $('inMsg').className = 'msg attention'; }
  else if (cl && CLB[cl.stage]) msg('inMsg', tr(CLB[cl.stage]), !/fail/.test(cl.stage));
  else msg('inMsg', data.offer ? tr('baReady') : tr('baNoOffer'), true);
  // Show the persisted slot/price/duration/phone summary before a later fake consent.
  // Refresh only the same conversation; openConversation also guards late responses.
  const refresh=openConversation(ctx.cid),refreshGen=convGen;
  await refresh;
  if(!conversationCurrent({...ctx,gen:refreshGen}))return;
  if (cl && cl.bookingId) loadBookingsView();
}
async function loadLocalSalesStatus(cid) {
  const ctx=conversationContext(cid),el=$('localSalesStatus');if(!el||!conversationCurrent(ctx))return;
  el.textContent=tr('lsLoading');
  const {status,data}=await api(`/api/tenants/${tenantId}/inbox/conversations/${cid}/local-sales-status`);
  if(!conversationCurrent(ctx)||el!==$('localSalesStatus'))return;
  if(status===403){el.textContent=tr('lsForbidden');return;}
  const valid=status===200&&data.localFixture===true&&data.sendAuthorized===false&&Array.isArray(data.operations)&&data.operations.every(o=>o&&typeof o.text==='string'&&typeof o.outboundState==='string'&&typeof o.costState==='string'&&o.localFixture===true&&o.sendAuthorized===false&&['uncertain','reviewRequired','grantRevoked','grantStopped','grantExpired','grantChanged','catalogChanged','newerInquiry'].every(k=>typeof o[k]==='boolean')&&(o.orderId==null||typeof o.orderId==='string')&&(o.orderStatus==null||typeof o.orderStatus==='string'));
  if(!valid){el.textContent=tr('lsInvalid');return;}
  const states={prepared:'lsStPrepared',leased:'lsStLeased',unknown:'lsStUnknown',accepted:'lsStAccepted',rejected:'lsStRejected',cancelled:'lsStCancelled',delivered:'lsStDelivered',read:'lsStRead'};
  el.innerHTML=`<details class="localStatusDisclosure" ${data.operations.length?'open':''}><summary>${tr('lsTitle')}</summary><p class="mut small">${tr('lsSub')}</p>`+(data.operations.length?data.operations.map(o=>{
   const warnings=[];if(o.grantRevoked)warnings.push('lsWRevoked');if(o.grantStopped)warnings.push('lsWStopped');if(o.grantExpired)warnings.push('lsWExpired');if(o.grantChanged)warnings.push('lsWChanged');if(o.catalogChanged)warnings.push('lsWCatalog');if(o.newerInquiry)warnings.push('lsWNewer');if(o.reviewRequired)warnings.push('lsWReview');if(o.uncertain)warnings.push('lsWUncertain');
   const costs={held:'lsCostHeld',settled:'lsCostSettled',released:'lsCostReleased'};
   return `<div class="msgBox"><b>${esc(states[o.outboundState]?tr(states[o.outboundState]):tr('lsStFallback'))}</b><p class="prewrap">${esc(o.text)}</p><div class="mut small">${esc(costs[o.costState]?tr(costs[o.costState]):tr('lsCostFallback'))}</div>${o.orderId?`<div class="mut small lsOrderLinked">${esc(tr('lsOrderLinked',{id:o.orderId,status:OSTATUS[o.orderStatus]?tr(OSTATUS[o.orderStatus]):String(o.orderStatus||'')}))}</div>`:''}${warnings.map(w=>`<p class="msg err">${esc(tr(w))}</p>`).join('')}<div class="mut small">${tr('lsLocalOnly')}</div></div>`;
  }).join(''):`<p class="mut">${tr('lsEmpty')}</p>`)+`</details>`;
}
async function salesAssist() {
  if (!openConv) return;
  const ctx=conversationContext();
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${openConv}/sales-assist`, { method: 'POST', body: '{}' });
  if(!conversationCurrent(ctx))return;
  if (status !== 200) return msg('inMsg', data.error || tr('errGeneric'), false);
  // جولة 149: نتيجة الإغلاق (محاكاة محوّل موسومة) تتقدم رسالة المسودة العامة
  const CL = { catalog_ambiguous: 'catalogAmbiguous', order_created: 'clCreated', confirmed: 'clConfirmed', blocked_payment_claim: 'clPayClaim', create_failed: 'clFailed', confirm_failed: 'clFailed', awaiting_shopper_confirm: 'clAwaiting', awaiting_terms_confirm: 'clAwaitingTerms', closed: 'clClosed', not_simulation_channel: 'clNotSim', terms_changed_represented: 'clRepresented',details_changed_review_required:'clDetailsReview' };
  const cl = data.closing;
  if (cl && cl.stage === 'catalog_ambiguous') { $('inMsg').textContent = tr('catalogAmbiguous'); $('inMsg').className = 'msg attention'; }
  else if (cl && CL[cl.stage]) msg('inMsg', tr(CL[cl.stage], { total: cl.total != null ? tr('amountEGP', { n: cl.total }) : '' }), !/fail/.test(cl.stage));
  else msg('inMsg', data.quote ? tr('saReady') : tr('saNoIntent'), true);
  await loadSalesQuotes(ctx.cid);
  if(!conversationCurrent(ctx))return;
  if (cl && cl.orderId) loadOrders();
}
// تجهيز محلي موسوم (068/110): ظرف محاكاة + حجز كلفة — لا إرسال ولا نشر ولا خصم فعلي أبدًا
async function prepareLocalSales(qid) {
  if (!openConv || !qid) return;
  const ctx=conversationContext();
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${openConv}/sales-quotes/${encodeURIComponent(qid)}/prepare-local`, { method: 'POST', body: '{}' });
  if(!conversationCurrent(ctx))return;
  if (status !== 200) return msg('inMsg', (data && (data.detail ? data.error + ' (' + data.detail + ')' : data.error)) || tr('errGeneric'), false);
  msg('inMsg', data.operation && data.operation.duplicate ? tr('qpDuplicate') : tr('qpPrepared'), true);
  await loadSalesQuotes(ctx.cid);
  if(!conversationCurrent(ctx))return;
  await loadLocalSalesStatus(ctx.cid);
}
async function suggestReply() {
  if (!openConv) return;
  const ctx=conversationContext();
  const { status, data } = await api(`/api/tenants/${tenantId}/inbox/conversations/${openConv}/suggest`, { method: 'POST', body: '{}' });
  if(!conversationCurrent(ctx))return;
  if (status === 200) { msg('inMsg', tr('inMsgSuggMock'), true); openConversation(openConv); }
  else msg('inMsg', data.error || tr('errGeneric'), false);
}

// سجل العملاء (الجولة 82): تجميع عرضي من الأوردرات المسجلة — ليس تأكيد هوية
let lastCustomers = [], custNextCursor = null, custAsOf = null, custTotal = 0, custTruncated = false;
async function loadCustomers(cursor = null) {
  const box = $('custList');
  if (!box) return;
  let url = `/api/tenants/${tenantId}/customers`;
  if (cursor && custAsOf) url += `?cursor=${encodeURIComponent(cursor)}&asOf=${encodeURIComponent(custAsOf)}`;
  const { status, data } = await api(url);
  if (status !== 200) { box.innerHTML = `<p class="mut">${esc((data && data.error) || tr('errGeneric'))}</p>`; return; }
  lastCustomers = cursor ? lastCustomers.concat(data.customers || []) : (data.customers || []);
  custNextCursor = data.nextCursor;
  custAsOf = data.asOf || custAsOf;
  custTotal = numOrQ(data.totalCustomers);
  custTruncated = data.truncated === true || data.nextCursor != null;
  renderCustomers();
}
function renderCustomers() {
  const box = $('custList');
  if (!box) return;
  box.innerHTML = lastCustomers.map((c, i) =>
    `<div class="msgBox"><div class="row"><b><bdi>${esc(c.customerName)}</bdi></b><span class="mut" dir="ltr">${esc(c.phone)}</span></div>
     <div class="mut small">${tr('custOrders', { n: c.ordersCount })} · ${tr('custTotal')}: ${tr('amountEGP', { n: numOrQ(c.totalRecorded) })} (${tr('custIncludesDrafts')}) · ${tr('custPaidVerified')}: ${tr('amountEGP', { n: numOrQ(c.totalPaidVerified) })}${c.canceledCount ? ' · ' + tr('custCanceled', { n: c.canceledCount }) : ''} · ${tr('custLastOrder')}: ${esc(new Date(c.lastOrderAt).toLocaleString(dtLocale()))}</div>
     <button class="ghost p6" data-action="toggleCustomerOrders" data-idx="${i}">${tr('fullDetails')}</button><div id="cx${i}"></div></div>`
  ).join('') || `<p class="mut">${tr('custNone')}</p>`;
  if (lastCustomers.length) {
    box.innerHTML += `<div class="mut small">${tr('custShown', { shown: lastCustomers.length, total: custTotal })} · ${tr('custSnapshot')}${custTruncated ? ' · ' + tr('custTruncNote') : ''}</div>` +
      (custNextCursor != null ? `<button class="ghost" data-action="loadMoreCustomers">${tr('custMore')}</button>` : '');
  }
}
function custOrderLine(o) {
  return `<div class="mut small"><bdi>${esc(o.productTitle ?? tr('orderTitleUnrecorded'))}</bdi> ×${esc(numOrQ(o.qty))} · ${tr('amountEGP', { n: numOrQ(o.total) })} · ${esc(OSTATUS[o.status] ? tr(OSTATUS[o.status]) : o.status)} · ${esc(new Date(o.createdAt).toLocaleString(dtLocale()))}</div>`;
}
async function toggleCustomerOrders(i) {
  const c = lastCustomers[i], el = $('cx' + i);
  if (!c || !el) return;
  if (el.dataset.open === '1') { el.innerHTML = ''; el.dataset.open = '0'; return; }
  el.dataset.open = '1';
  el.dataset.phone = c.phone;
  el.textContent = tr('odLoading');
  const { status, data } = await api(`/api/tenants/${tenantId}/customers/${encodeURIComponent(c.phone)}/orders`);
  if (el.dataset.open !== '1') return;
  if (status !== 200) { el.dataset.open = '0'; el.innerHTML = `<p class="msg err">${tr('odFetchErr')}</p>`; return; }
  el.dataset.cursor = data.nextCursor || '';
  el.innerHTML = (data.orders || []).map((o) => custOrderLine(o)).join('') || `<p class="mut">${tr('custNone')}</p>`;
  if (data.nextCursor) el.insertAdjacentHTML('beforeend', `<button class="ghost p6" data-action="loadMoreCustOrders">${tr('custMore')}</button>`);
}
async function loadMoreCustOrders(phone, btn) {
  const el = [...document.querySelectorAll('[id^="cx"]')].find((x) => x.dataset.phone === phone);
  if (!el || !el.dataset.cursor) return;
  const { status, data } = await api(`/api/tenants/${tenantId}/customers/${encodeURIComponent(phone)}/orders?cursor=${encodeURIComponent(el.dataset.cursor)}`);
  if (status !== 200) return;
  btn.remove();
  el.insertAdjacentHTML('beforeend', (data.orders || []).map((o) => custOrderLine(o)).join(''));
  el.dataset.cursor = data.nextCursor || '';
  if (data.nextCursor) el.insertAdjacentHTML('beforeend', `<button class="ghost p6" data-action="loadMoreCustOrders">${tr('custMore')}</button>`);
}

let contentCalendarGen=0,contentCalendarData=null;
let calMode='month',calExtra=[];
function renderContentCalendar() {
  const el=$('contentCalendar');if(!el||!contentCalendarData)return;
  const d=contentCalendarData,[year,month]=d.month.split('-').map(Number),days=new Date(Date.UTC(year,month,0)).getUTCDate(),offset=(new Date(Date.UTC(year,month-1,1)).getUTCDay()+1)%7;
  const names=['dSat','dSun','dMon','dTue','dWed','dThu','dFri'];
  const nowT=Date.now(),up=d.items.concat(calExtra).filter(x=>Date.parse(x.scheduledAt)>=nowT).sort((p,q)=>Date.parse(p.scheduledAt)-Date.parse(q.scheduledAt)).slice(0,8);
  const upEl=$('calUpcoming');if(upEl)upEl.innerHTML=`<h3>${esc(tr('calUpcoming'))}</h3>`+(up.length?`<ul class="upList">${up.map(x=>`<li><button class="calItem ghost" data-action="openCalendarPlan" data-plan="${esc(x.planId)}"><span>${esc(x.caption)}</span><small>${esc(new Date(x.scheduledAt).toLocaleString(dtLocale(),{timeZone:'Africa/Cairo',weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</small></button></li>`).join('')}</ul>`:`<p class="mut emptyNote">${esc(tr('calNoUpcoming'))}</p>`);
  const wk=calMode==='week',todayD=new Date().toLocaleDateString('sv-SE',{timeZone:'Africa/Cairo'}),sel=todayD.startsWith(d.month+'-')?Number(todayD.slice(8)):1,selDow=(new Date(Date.UTC(year,month-1,sel)).getUTCDay()+1)%7,wkStart=sel-selDow,inWeek=i=>!wk||(i+1>=wkStart&&i+1<wkStart+7);
  const wb=$('calModeBtns');if(wb)wb.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.mode===calMode));
  el.innerHTML=`<div class="contentMonthGrid">${names.map(k=>`<b class="calWeekday">${esc(tr(k))}</b>`).join('')}${wk?'':Array.from({length:offset},()=>'<div aria-hidden="true"></div>').join('')}${Array.from({length:days},(_,i)=>{if(!inWeek(i))return '';const day=d.month+'-'+String(i+1).padStart(2,'0');return `<section class="contentDay"><b>${i+1}</b>${d.items.filter(x=>x.day===day).map(x=>`<button class="calItem ghost" data-action="openCalendarPlan" data-plan="${esc(x.planId)}"><span>${esc(x.caption)}</span><small>${esc(new Date(x.scheduledAt).toLocaleTimeString(dtLocale(),{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'}))} · ${esc(tr('calLocalItem'))}</small></button>`).join('')}</section>`}).join('')}</div>`;
  $('calMsg').textContent=d.truncated?tr('calTruncated'):d.items.length?'':tr('calEmpty');
}
async function loadContentCalendar(){
  window.calSync&&window.calSync();
  const month=$('calMonth').value,ctx={gen:++contentCalendarGen,auth:authGen,tenant:tenantId};contentCalendarData=null;$('contentCalendar').innerHTML='';$('calMsg').textContent=tr('calLoading');
  const {status,data}=await api(`/api/tenants/${tenantId}/content-calendar?month=${encodeURIComponent(month)}`);
  if(ctx.gen!==contentCalendarGen||ctx.auth!==authGen||ctx.tenant!==tenantId)return;
  if(status!==200||data.month!==month||data.localOnly!==true||data.timezone!=='Africa/Cairo'||!Array.isArray(data.items)||data.items.length>200||data.items.some(x=>typeof x.caption!=='string'||typeof x.planId!=='string'||typeof x.day!=='string'||!x.day.startsWith(month+'-')||!Number.isFinite(Date.parse(x.scheduledAt)))){$('calMsg').textContent=tr('calFailed');return;}
  contentCalendarData=data;calExtra=[];renderContentCalendar();
  try{const[yy,mm]=month.split('-').map(Number),nx=new Date(Date.UTC(yy,mm,1)).toISOString().slice(0,7),r2=await api(`/api/tenants/${tenantId}/content-calendar?month=${nx}`);
    if(ctx.gen===contentCalendarGen&&ctx.auth===authGen&&ctx.tenant===tenantId&&r2.status===200&&Array.isArray(r2.data?.items)&&r2.data.month===nx){calExtra=r2.data.items.filter(x=>typeof x.caption==='string'&&typeof x.planId==='string'&&Number.isFinite(Date.parse(x.scheduledAt))).slice(0,100);renderContentCalendar();}}catch{}
}
let manualPostPending=false,manualPostAttempt=null;
function newManualPost(){if(manualPostPending||!manualPostAttempt?.saved)return;manualPostAttempt=null;$('manualPostCaption').value='';localizedMsg('manualPostStatus','manualPostNewReady',true);$('newManualPost').disabled=true;$('manualPostCaption').focus();}
async function saveManualPost(){
 if(manualPostPending)return;
 const day=$('manualPostDay').value,caption=$('manualPostCaption').value;
 if(!day||!caption.trim())return localizedMsg('manualPostStatus','manualPostMissing',false);
 const ctx={auth:authGen,tenant:tenantId,detail:planDetailGen},payload=JSON.stringify({day,caption});
 if(!manualPostAttempt||manualPostAttempt.payload!==payload)manualPostAttempt={payload,key:'manual-'+crypto.randomUUID()};
 const pending={};manualPostPending=pending;$('saveManualPost').disabled=true;$('newManualPost').disabled=true;
 try{const r=await api(`/api/tenants/${ctx.tenant}/manual-plans`,{method:'POST',body:JSON.stringify({day,caption,idempotencyKey:manualPostAttempt.key})});
 if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;
 if(![200,201].includes(r.status))return localizedMsg('manualPostStatus',r.status===400?'manualPostInvalid':r.status===409?'manualPostConflict':r.status===401?'manualPostSignIn':r.status===403?'manualPostForbidden':'manualPostUnknown',false);
 const receipt=r.data,validReceipt=receipt&&typeof receipt.plan?.id==='string'&&/^pln_[A-Za-z0-9_-]+$/.test(receipt.plan.id)&&receipt.localOnly===true&&receipt.chargedPoints===0&&(r.status===200?receipt.duplicate===true:receipt.duplicate!==true);
 if(!validReceipt)return localizedMsg('manualPostStatus','manualPostUnknown',false);
 manualPostAttempt.saved=true;localizedMsg('manualPostStatus','manualPostSaved',true);const listed=await loadPlans(false,'manualPostReviewLoadFailed');if(ctx.auth!==authGen||ctx.tenant!==tenantId||ctx.detail!==planDetailGen)return;const detail=await openPlan(r.data.plan.id);if(ctx.auth!==authGen||ctx.tenant!==tenantId)return;if(listed===false||detail===false)localizedMsg('manualPostStatus','manualPostSavedReviewUnavailable',false);
 }finally{if(manualPostPending===pending)manualPostPending=false;if(ctx.auth===authGen&&ctx.tenant===tenantId){$('saveManualPost').disabled=false;$('newManualPost').disabled=!manualPostAttempt?.saved;}}
}
async function genPlan() {
  const w = $('planWeek').value;
  if (!w) return msg('plMsg', tr('plPickWeek'), false);
  const { status, data } = await api(`/api/tenants/${tenantId}/plans`, { method: 'POST', body: JSON.stringify({ weekStart: w, idempotencyKey: 'ui-plan-' + w }) });
  if (status === 201 || status === 200) { msg('plMsg', tr(data.duplicate ? 'plDup' : 'plCreated') + tr('capBalSuffix') + data.balance, true); refreshBalance(); loadPlans(); openPlan(data.plan.id); }
  else msg('plMsg', data.error || tr('errGeneric'), false);
}
function mockLocalDate(iso) {
  const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}
async function loadMockPublish() {
  const fields = $('mpFields'); fields.disabled = true;
  try {
    const {status,data} = await api(`/api/tenants/${tenantId}/mock-publishing`);
    if (status !== 200) { $('mpStatus').textContent = data.error || tr('mpLoadErr'); $('mpJobs').textContent = ''; return; }
    fields.disabled = false;
    const p = data.policy;
    $('mpEnabled').checked = p?.enabled === true;
    $('mpStart').value = mockLocalDate(p?.starts_at || new Date());
    $('mpEnd').value = mockLocalDate(p?.ends_at || new Date(Date.now()+7*86400000));
    $('mpCap').value = p?.daily_cap || 2;
    $('mpStatus').textContent = p ? tr(p.enabled ? 'mpPolicyOn' : 'mpPolicyOff', { gen: p.generation }) : tr('mpNoPolicy');
    const st = {queued:'mpStQueued',simulated:'mpStSimulated',skipped:'mpStSkipped'};
    const reasons = {'disabled':'mpRDisabled','policy-changed':'mpRPolicyChanged','outside-window':'mpROutsideWindow','content-changed-or-rejected':'mpRContentChanged','daily-cap':'mpRDailyCap','already-simulated':'mpRAlreadySim','local-mock-only':'mpRLocalMock'};
    $('mpJobs').innerHTML = (data.jobs || []).map(j=>`<div class="msgBox"><div>${esc(j.caption_snapshot)}</div><span class="pill">${esc(st[j.status] ? tr(st[j.status]) : j.status)}</span><div class="mut small">${esc(new Date(j.scheduled_at).toLocaleString(dtLocale()))} · ${esc(reasons[j.reason] ? tr(reasons[j.reason]) : (j.reason ? tr('mpRUnknown') : tr('mpRPending')))}</div></div>`).join('');
  } catch (e) { if (e && e.stale) return; $('mpStatus').textContent = tr('mpConnErr'); $('mpJobs').textContent=''; }
}
async function mockPublishAction(action, body) {
  $('mpFields').disabled = true;
  try {
    const {status,data}=await api(`/api/tenants/${tenantId}/mock-publishing/${action}`,{method:'POST',body:JSON.stringify(body)});
    msg('mpMsg',status===200 ? (action==='run' ? tr('mpRunMsg', { processed: data.processed, skipped: data.skipped }) : action==='enqueue' ? tr('mpEnqueueMsg', { queued: data.queued }) : tr('mpPolicySaved')) : (data.error || tr('mpOpErr')),status===200);
  } catch (e) { if (e && e.stale) return; msg('mpMsg',tr('mpConnErr2'),false); }
  await loadMockPublish();
}
function saveMockPublishPolicy() {
  const start=new Date($('mpStart').value),end=new Date($('mpEnd').value);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return msg('mpMsg',tr('mpBadDates'),false);
  return mockPublishAction('policy',{enabled:$('mpEnabled').checked,startsAt:start.toISOString(),endsAt:end.toISOString(),dailyCap:Number($('mpCap').value)});
}
function enqueueMockPublish(){return mockPublishAction('enqueue',{planId:$('mpPlan').value.trim()});}
function runMockPublish(){return mockPublishAction('run',{});}

let lastPlanRows=[],planNextCursor=null,planAsOf=null,planListGen=0,planDetailGen=0;
async function loadPlans(more=false,feedbackKey=null){const cursor=more?planNextCursor:null;if(more&&!cursor)return;const gen=++planListGen;$('planMore').disabled=true;try{const {status,data}=await api(`/api/tenants/${tenantId}/plans${cursor?'?cursor='+encodeURIComponent(cursor):''}`);if(gen!==planListGen)return;if(status!==200){if(feedbackKey)localizedMsg('plMsg',feedbackKey,false);else msg('plMsg',data.error||tr('errGeneric'),false);return false;}lastPlanRows=more?[...lastPlanRows,...data.plans.filter(p=>!lastPlanRows.some(x=>x.id===p.id))]:data.plans||[];lastPlans=lastPlanRows.map(p=>p.id);planNextCursor=data.nextCursor||null;planAsOf=data.asOf;renderPlans();return true;}finally{if(gen===planListGen)$('planMore').disabled=false;}}
function renderPlans(){
 $('planMore').hidden=!planNextCursor;$('planScope').textContent=tr('planLoaded',{n:lastPlanRows.length})+(planAsOf?' · '+new Date(planAsOf).toLocaleString(dtLocale()):'');
  $('planList').innerHTML = lastPlanRows.map((p, pi) =>
    `<div class="row m6p" data-action="openPlan" data-idx="${pi}"><span>${p.manualDay?'<bdi>'+esc(p.manualDay)+'</bdi> · <bdi>'+esc(p.manualCaption)+'</bdi>':tr('plWeekRow', { week: '<bdi class="usageBoundary">'+esc(p.weekStart)+'</bdi>' })}</span><span class="pill">${esc(({ draft: 'plStDraft', approved: 'plStApproved', scheduled: 'plStScheduled' })[p.status] ? tr(({ draft: 'plStDraft', approved: 'plStApproved', scheduled: 'plStScheduled' })[p.status]) : p.status)}</span></div>`
  ).join('') || `<p class="mut">${tr('plNoPlans')}</p>`;
}
const DAYS_AR = ['dSat', 'dSun', 'dMon', 'dTue', 'dWed', 'dThu', 'dFri'];
let openPlanId = null, lastPlans = [];
async function openPlan(pid) {
  $('mpPlan').value = pid;
  openPlanId = pid;
  const ctx={id:pid,gen:++planDetailGen,auth:authGen};$('planDetail').innerHTML='';window._planItems=[];window._planItemsFull=[];
  const { status,data } = await api(`/api/tenants/${tenantId}/plans/${pid}`);
  if(ctx.gen!==planDetailGen||ctx.id!==openPlanId||ctx.auth!==authGen)return;
  if(status!==200||!data.plan)return false;
  const PST = { pending: 'piStPending', approved: 'piStApproved', rejected: 'piStRejected', scheduled: 'piStScheduled' };
  window._planItems = (data.items || []).map((i) => i.id);
  window._planItemsFull = data.items || [];
  $('planDetail').innerHTML = (data.items || []).map((i, ii) =>
    `<div class="msgBox">
     <div class="row"><b>${esc(DAYS_AR[i.dayIndex] ? tr(DAYS_AR[i.dayIndex]) : '')}</b><span class="pill">${esc(PST[i.status] ? tr(PST[i.status]) : i.status)}</span></div>
     ${i.status==='scheduled'?`<div class="m4">${esc(i.caption)}</div>`:`<label class="fld">${hdRoot.lang==='ar'?'نص المنشور للمراجعة':'Post text for review'}<textarea rows="4" maxlength="8000" data-plan-caption="${ii}">${esc(i.caption)}</textarea></label><button class="ghost" data-action="savePlanCaption" data-idx="${ii}">${hdRoot.lang==='ar'?'احفظ النص، يلغي اعتماده السابق':'Save text, clears its previous approval'}</button>`}${i.captionMock?`<span class="mut">${tr('tagMock')}</span>`:''}
     ${i.scheduledAt ? `<div class="mut">${tr('piLocalTime', { ts: esc(new Date(i.scheduledAt).toLocaleString(dtLocale())) })}</div>` : ''}
     ${i.status === 'pending' ? `<button class="ghost p6" data-action="approveItem" data-idx="${ii}">${tr('piApproveBtn')}</button>` : ''}${['pending','approved'].includes(i.status)?`<button class="ghost p6" data-action="rejectPlanItem" data-idx="${ii}">${hdRoot.lang==='ar'?'استبعد هذا المنشور من الجدولة':'Exclude this post from scheduling'}</button>`:''}</div>`
  ).join('') + (data.plan.status !== 'scheduled' ? `<button data-action="approveAndSchedule">${tr('plApproveScheduleBtn')}</button>` : '');
 return true;
}
async function rejectPlanItem(index){
 const item=window._planItemsFull?.[index];if(!item)return;if(planCaptionDirty(item.id))return warnUnsavedPlan();
 const ctx={id:openPlanId,gen:planDetailGen,auth:authGen,tenant:tenantId};
 const res=await api(`/api/tenants/${ctx.tenant}/plans/items/${encodeURIComponent(item.id)}/reject`,{method:'POST',body:JSON.stringify({expectedVersion:item.version})});
 if(ctx.id!==openPlanId||ctx.gen!==planDetailGen||ctx.auth!==authGen||ctx.tenant!==tenantId)return;
 msg('plMsg',res.status===200?(hdRoot.lang==='ar'?'استُبعد المنشور من الجدولة. تقدر تعدل النص وتراجعه من جديد.':'Post excluded from scheduling. You can edit and review it again.'):(res.data.error||tr('errGeneric')),res.status===200);if(res.status===200){await openPlan(ctx.id);loadPlans();}
}
async function savePlanCaption(index){
 const item=window._planItemsFull?.[index],input=document.querySelector(`[data-plan-caption="${index}"]`);if(!item||!input)return;
 const ctx={id:openPlanId,gen:planDetailGen,auth:authGen,tenant:tenantId},caption=input.value;const button=document.querySelector(`[data-action="savePlanCaption"][data-idx="${index}"]`);button.disabled=true;
 const res=await api(`/api/tenants/${ctx.tenant}/plans/items/${encodeURIComponent(item.id)}/edit`,{method:'POST',body:JSON.stringify({caption,expectedVersion:item.version})});
 if(ctx.id!==openPlanId||ctx.gen!==planDetailGen||ctx.auth!==authGen||ctx.tenant!==tenantId)return;button.disabled=false;
 if(res.status!==200)return msg('plMsg',res.data.error||tr('errGeneric'),false);
 msg('plMsg',hdRoot.lang==='ar'?'اتحفظ النص. راجعه واعتمده من جديد قبل الجدولة.':'Text saved. Review and approve it again before scheduling.',true);await openPlan(ctx.id);loadPlans();
}
function planCaptionDirty(iid){const index=window._planItemsFull.findIndex(x=>x.id===iid),input=document.querySelector(`[data-plan-caption="${index}"]`);return input&&input.value!==window._planItemsFull[index].caption;}
function warnUnsavedPlan(){msg('plMsg',hdRoot.lang==='ar'?'احفظ تعديلات النص قبل الاعتماد أو الجدولة.':'Save text changes before approval or scheduling.',false);}
async function approveItem(iid) {
  if(planCaptionDirty(iid))return warnUnsavedPlan();
  const ctx={id:openPlanId,gen:planDetailGen,auth:authGen};
  if (typeof iid !== 'string' || !iid) return;
  const it = (window._planItemsFull || []).find((x) => x.id === iid);
  if (!it) return;
  const r = await api(`/api/tenants/${tenantId}/plans/items/${encodeURIComponent(iid)}/approve`, { method: 'POST', body: JSON.stringify({ expectedVersion: it.version }) });
  if(ctx.id!==openPlanId||ctx.gen!==planDetailGen||ctx.auth!==authGen)return;
  if (r.status !== 200) msg('plMsg', r.data.error || tr('errGeneric'), false);
  openPlan(openPlanId);
}
async function approveAndSchedule() {
  if((window._planItemsFull||[]).some(i=>planCaptionDirty(i.id)))return warnUnsavedPlan();
  const pid = openPlanId,gen=planDetailGen,auth=authGen;if(!pid)return;
  const a = await api(`/api/tenants/${tenantId}/plans/${pid}/approve`, { method: 'POST', body: '{}' });
  if(pid!==openPlanId||gen!==planDetailGen||auth!==authGen)return;
  if (a.status !== 200) return msg('plMsg', a.data.error || tr('errGeneric'), false);
  const sc = await api(`/api/tenants/${tenantId}/plans/${pid}/schedule`, { method: 'POST', body: '{}' });
  if(pid!==openPlanId||gen!==planDetailGen||auth!==authGen)return;
  msg('plMsg', sc.status === 200 ? tr('plScheduledMsg') : (sc.data.error || tr('errGeneric')), sc.status === 200);
  loadPlans(); openPlan(pid);
}

// مسح الحالة الحساسة عند أي انتقال هوية (مراجعة 140): كاشات الذاكرة وDOM
// المستأجر السابق لا يجوز أن تبقى لحظة واحدة أمام المستخدم التالي على نفس الجهاز —
// الرصيد والكشوف والمحادثات والمسودات بيانات جمهورها المستأجر صاحبها فقط.
function clearAssistantSettingsState(){
 shippingConfig=null;const sd=document.querySelector("#shippingDialog");sd?.close();sd?.remove();
 settingsGeneration++;assistantPromptGeneration++;nabihPromptPending=null;merchantMethodsLoad++;merchantMethodsRevision=null;merchantMethodsOwner=false;merchantMethodsIdentity=null;
 for(const id of ['npMerchant','piVodafone','piInstapay','piCashNote','memEmail','acMaxTotal','acCap'])if($(id)){$(id).value='';$(id).disabled=true;}
 for(const id of ['npPlatform','npBoundary','npMeta','npMsg','piAudit','piMsg','acLog','acMeta','acMsg','memMsg','pmcfgMsg'])if($(id))$(id).textContent='';
 for(const id of ['npSave','piSave','acSave'])if($(id))$(id).style.display='none';
 for(const id of ['acEnabled','pmcfgCod','pmcfgVodafone','pmcfgInstapay'])if($(id)){$(id).checked=false;$(id).disabled=true;}
 if($('pmcfgSave'))$('pmcfgSave').disabled=true;
 document.querySelectorAll('#secList input').forEach(x=>{x.checked=false;x.disabled=true;});const inv=document.querySelector('[data-action="doInvite"]');if(inv)inv.disabled=true;
}
function clearSensitiveState() {
 if(typeof resetMerchantRehearsal==='function')resetMerchantRehearsal();
 commentReplyPending.clear();commentReplyUncertain.clear();commentApprovalReviewed.clear();
 manualPostAttempt=null;manualPostPending=false;for(const id of ['manualPostDay','manualPostCaption'])if($(id))$(id).value='';if($('manualPostStatus'))$('manualPostStatus').textContent='';if($('saveManualPost'))$('saveManualPost').disabled=false;if($('newManualPost'))$('newManualPost').disabled=true;
 resetAssistantTrial();
 campaignPrepEpoch++;campaignPrepCurrent=null;campaignPrepBusy=false;for(const id of ['campaignPrepList','campaignPrepEditor','campaignPrepStatus'])if($(id))$(id).replaceChildren();
 clearAssistantSettingsState();
 studioEpoch++;studioCurrent=null;$('studioBriefList')?.replaceChildren();$('studioBriefEditor')?.replaceChildren();if($('studioBriefStatus'))$('studioBriefStatus').textContent='';
 inboxFilter='open';inboxSearch='';if($('inboxSearch'))$('inboxSearch').value='';$('threadToolbar')?.replaceChildren();if($('internalNoteComposer'))$('internalNoteComposer').hidden=true;if($('conversationNote'))$('conversationNote').value='';if($('conversationNoteStatus'))$('conversationNoteStatus').textContent='';
 commentNotificationGen++;$('cmNotificationRehearsal')?.replaceChildren();if($('cmNotificationRehearsal'))$('cmNotificationRehearsal').hidden=true;commentLoadGen++;commentWorkflowGen++;commentWorkflowState=null;commentProductOptions=[];commentPostMappings=[];$('cmPostMapPanel')?.replaceChildren();$('cmSimProductWrap')?.replaceChildren();commentFilter='open';commentChannelFilter='all';$('cmWorkflowPanel')?.replaceChildren();if($('cmLoadStatus'))$('cmLoadStatus').textContent='';
 aiModuleLoad++;$('aiModulesPanel')?.replaceChildren();
 contextLoad++;document.querySelectorAll(".nabihContext").forEach(el=>el.remove());
 contentCalendarGen++;contentCalendarData=null;for(const id of ['contentCalendar','calMsg'])if($(id))$(id).textContent='';
  topupListGen++;topupNextCursor=null;topupAsOf=null;if($('topupScope'))$('topupScope').textContent='';if($('topupMore'))$('topupMore').hidden=true;
  planListGen++;planDetailGen++;lastPlanRows=[];lastPlans=[];planNextCursor=null;planAsOf=null;openPlanId=null;window._planItems=[];window._planItemsFull=[];if($('planScope'))$('planScope').textContent='';if($('planMore'))$('planMore').hidden=true;
  accountPasswordBusy=false;if($('apSave'))$('apSave').disabled=false;for(const id of ['apCurrent','apNew','apConfirm'])if($(id))$(id).value='';if($('apMsg'))$('apMsg').textContent='';
  localizedMessages.clear(); editingProduct=null;renderProductEditor();
  for (const id of ['pMsg','ciMsg']) { const el=$(id); if(el) { el.textContent=''; el.className='msg'; } }
  for (const id of ['pTitle','pPrice','pStock','pDuration']) if($(id)) $(id).value='';
  if($('pKind')) $('pKind').value='goods';
  syncProductKindFields();
  lastTopups = null; lastStatement = null; lastInfRuns = null; lastProducts = [];
  lastAlertsData = null; lastSummary = null; lastSummaryInputs = null; lastGovRates = null;
  ordersLoadGeneration++;ordersNextCursor=null;ordersAsOf=null;if($('orderScope'))$('orderScope').textContent='';if($('orderMore'))$('orderMore').hidden=true;
  usageGeneration++;if($('usageFrom'))$('usageFrom').value='';if($('usageTo'))$('usageTo').value='';if($('usageMsg'))$('usageMsg').textContent='';
  convLoadGeneration++;convNextCursor=null;convAsOf=null;if($('convScope'))$('convScope').textContent='';if($('convMore'))$('convMore').hidden=true;
  convGen++;lastInfRuns=null;$('msgList').innerHTML='';
  lastOrders = []; odOpen = null; openConv = null; lastConvs = []; lastConvRows = [];
  catalogStatus=null; clearCatalogPreview(); if ($('ciCsv')) $('ciCsv').value=''; if ($('ciFile')) $('ciFile').value='';window.refreshLocalFilePickers?.(); if ($('ciMsg')) $('ciMsg').textContent='';
  lastOb = null; commentsData = []; commentsTruncated = false; autoRulesData = [];
  lastCustomers = []; custNextCursor = null; custAsOf = null; custTotal = 0; custTruncated = false;
  bkServices = []; bkServiceId = ''; bkSetup = null; bkSlots = []; bkBookings = []; bkPicked = null; bkResources = [];
  rcSources = []; rcItems = [];
  for (const id of ['usageStatement', 'myTopups', 'infList', 'msgList', 'quoteList', 'offerList',
    'localSalesStatus', 'convList', 'orderList', 'ovOrders', 'planList', 'planDetail', 'mpJobs',
    'prodList', 'alertList', 'custList', 'commentsList', 'bkList', 'bkResources', 'rcSrcList', 'accountInfo']) {
    const el = $(id); if (el) el.innerHTML = '';
  }
  for (const id of ['balance', 'ovBalance', 'drawerBalanceVal', 'bizName', 'duName', 'duSub', 'userEmail']) {
    const el = $(id); if (el) el.textContent = '';
  }
}
function logout() { authGen++; clearSensitiveState(); sessionStorage.clear(); token = ''; tenantId = ''; $('dashView').classList.add('hidden'); $('authView').classList.remove('hidden'); }

// --- قنوات الويبهوك الواردة (حقيقية): المفتاح يظهر مرة واحدة عند الإنشاء ---
async function loadChannels() {
  const { status, data } = await api(`/api/tenants/${tenantId}/channels`);
  if (status !== 200) return;
  $('channelList').innerHTML = (data.channels || []).map((c) =>
    `<div class="row m6c"><span>${esc(c.name)}${c.kind === 'local-simulation' ? ` <span class="pill warn">${tr('chSim')}</span>` : ''}</span>${c.kind === 'local-simulation' ? `<span class="mut small">${tr('chSimLane')}</span>` : `<span class="mono">${esc(c.endpoint)}</span>`}<span class="pill">${c.status === 'active' ? tr('chActive') : tr('chInactive')}</span>
     ${c.status === 'active' ? `<button class="ghost w90" data-action="revokeChannel" data-id="${esc(c.id)}">${tr('chRevoke')}</button>` : ''}</div>`
  ).join('') || `<p class="mut">${tr('chNone')}</p>`;
}
async function createChannel() {
  const { status, data } = await api(`/api/tenants/${tenantId}/channels`, { method: 'POST', body: JSON.stringify({ name: $('chName').value.trim(), simulation: $('chSim') ? $('chSim').checked === true : false }) });
  if (status === 201) {
    msg('chMsg', tr(data.secret ? 'chCreated' : 'chSimCreated'), true);
    // 106: قناة المحاكاة لا سرّ لها إطلاقًا — لا نعرض صندوق مفتاح لها
    $('chSecret').innerHTML = data.secret ? `<div class="secretBox">${tr('chSecretBox')}<code>${esc(data.secret)}</code>${tr('chSecretHow', { hdr: '<span class="mono">x-channel-key</span>', endpoint: '<span class="mono">' + esc(data.channel.endpoint) + '</span>' })}</div>` : `<div class="secretBox">${tr('chSimNoSecret')}</div>`;
    $('chName').value = '';
    if ($('chSim')) $('chSim').checked = false;
    loadChannels();
  } else msg('chMsg', data.error || tr('errGeneric'), false);
}
async function revokeChannel(cid) {
  const { status, data } = await api(`/api/tenants/${tenantId}/channels/${cid}/revoke`, { method: 'POST', body: '{}' });
  if (status === 200) { msg('chMsg', tr('chRevoked'), true); loadChannels(); }
  else msg('chMsg', data.error || tr('errGeneric'), false);
}

// المستمع المفوّض الوحيد: يوزّع data-action على الدوال — بديل كل معالجات inline
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action, i = el.dataset.idx;
  if (a === 'loadContentCalendar') return loadContentCalendar();
  if (a === 'calMode') { calMode=el.dataset.mode==='week'?'week':'month'; return renderContentCalendar(); }
  if (a === 'openCalendarPlan') { showView('content'); return openPlan(el.dataset.plan); }
  if (a === 'showTab') return showTab(el.dataset.tab);
  if(a==='saveContextInstructions')return saveContextInstructions(el.dataset.scope);
  if(a==='reviewOrderCard')return reviewOrderCard(i);
  if(a==='newStudioBrief')return newStudioBrief();
  if(a==='loadStudioBriefs')return loadStudioBriefs();
  if(a==='openStudioBrief')return openStudioBrief(el.dataset.brief);
  if(a==='saveStudioBrief')return saveStudioBrief();
  if(a==='studioAction')return runStudioAction(el.dataset.stage,el.dataset.mode);
  if(a==='saveStudioImage')return saveStudioImage();
  if(a==='removeStudioImage')return saveStudioImage(true);
  if(a==='useStudioCopyForCampaign'){if(typeof adsShowTab==='function'&&document.querySelector('[data-ads-pane="campaigns"].hidden'))adsShowTab('campaigns');return useStudioCopyForCampaign();}
  if(a==='closeCampaignPrep')return closeCampaignPrep();
  if(a==='exportStudioBrief')return exportStudioBrief();
  if(a==='compactConfirmOrder')return compactConfirmOrder(Number(el.dataset.idx));
  if (a === 'showView') { e.preventDefault(); return showView(el.dataset.view); }
  if (a === 'setOvPeriod') return setOvPeriod(el.dataset.period);
  if (a === 'simulateComment') return simulateComment();
  if(a==='setInboxFilter')return setInboxFilter(el.dataset.filter);
  if(a==='toggleConversationState')return toggleConversationState();
  if(a==='saveConversationNote')return saveConversationNote();
  if(a==='openMerchantShipping')return openMerchantShipping();
  if(a==='cancelMerchantShipping')return closeMerchantShipping();
  if(a==='addShippingRegion')return addShippingRegion();
  if(a==='fillEgyptShipping')return fillEgyptShipping();
  if(a==='removeShippingRegion'){if(el.closest('dialog')?.dataset.saving!=='true')el.closest('.shippingRow')?.remove();return;}
  if(a==='saveMerchantShipping')return saveMerchantShipping();
  if(a==='animateNabih')return animateNabih(el);
  if(a==='filterComments')return filterComments(el.dataset.filter);
  if(a==='newCommentRule')return newCommentRule(el.dataset.preset);
  if(a==='moveCommentRule')return moveCommentRule(Number(el.dataset.idx),Number(el.dataset.delta));
  if(a==='removeCommentRule')return removeCommentRule(Number(el.dataset.idx));
  if(a==='editCommentPostMap')return editCommentPostMap(Number(el.dataset.idx));
  if(a==='reviewCommentApproval')return reviewCommentApproval(el.dataset.cid,el.dataset.rid);
  if(a==='retryReviewedCommentApproval')return retryReviewedCommentApproval(el.dataset.cid,el.dataset.rid);
  if(a==='startNewCommentReply')return startNewCommentReply(el.dataset.cid);
  if(a==='regenerateCommentDrafts')return regenerateCommentDrafts(el.dataset.cid);
  if(a==='saveCommentPostMap')return saveCommentPostMap();
  if(a==='saveCommentWorkflow')return saveCommentWorkflow();
  if(a==='loadCommentWorkflow')return loadCommentWorkflow();
  if(a==='previewCommentWorkflow')return previewCommentWorkflow();
  if(a==='useCommentFixtureMap')return useCommentFixtureMap();
  if(a==='runCommentNotificationRehearsal')return runCommentNotificationRehearsal();
  if(a==='simulateCustomComment')return simulateCustomComment();
  if(a==='loadComments')return loadComments();
  if (a === 'draftCommentReply') return draftCommentReply(el.dataset.cid);
  if (a === 'postCommentReply') return postCommentReply(el.dataset.cid, el.dataset.rid);
  if (a === 'addCommentRule') return addCommentRule();
  if (a === 'toggleAutoRule') return toggleAutoRule(el.dataset.rid, el.dataset.on === '1');
  if (a === 'bkConfirmTz') return bkConfirmTz();
  if (a === 'filterCommentChannel') return filterCommentChannel();
  if (a === 'bkServiceChanged') return;
  if (a === 'bkAddWindow') return bkAddWindow();
  if (a === 'bkDelWindow') return bkDelWindow(Number(el.dataset.idx));
  if (a === 'bkAddBlackout') return bkAddBlackout();
  if (a === 'bkAddResource') return bkAddResource();
  if (a === 'bkToggleResource') return bkToggleResource(t.dataset.id, t.dataset.on);
  if (a === 'bkToggleBlackout') return bkToggleBlackout(el.dataset.id, el.dataset.on === '1');
  if (a === 'bkPickSlot') return bkPickSlot(el.dataset.start);
  if (a === 'bkCreate') return bkCreate();
  if (a === 'rcAddSource') return rcAddSource();
  if (a === 'rcImport') return rcImport();
  if (a === 'rcDismiss') return rcResolve(el.dataset.id, 'dismiss');
  if (a === 'rcCancelB') return rcResolve(el.dataset.id, 'cancel');
  if (a === 'rcRebook') return rcResolve(el.dataset.id, 'rebook');
  if (a === 'bkAct') return bkAct(el.dataset.id, el.dataset.act);
  if (a === 'genCaptionIdx') return genCaptionIdx(Number(i));
  if (a === 'setThreshold') return setThreshold(Number(i));
  if (a === 'readAlert') return readAlert(el.dataset.id);
  if (a === 'revokeChannel') return revokeChannel(el.dataset.id);
  if(a==='reloadTopups')return loadMyTopups();if(a==='moreTopups')return loadMyTopups(true);
  if(a==='reloadPlans')return loadPlans();if(a==='morePlans')return loadPlans(true);
  if(a==='changeAccountPassword')return changeAccountPassword();
  if(a==='usageApply')return loadUsageStatement();if(a==='usageReset')return loadUsageStatement(true);
  if(a==='reloadConversations')return loadConversations();if(a==='loadMoreConversations')return loadConversations(true);
  if (a === 'openConversation') return openConversation(lastConvs[Number(i)]);
  if (a === 'openPlan') return openPlan(lastPlans[Number(i)]);
  if (a === 'rejectPlanItem') return rejectPlanItem(Number(i));
  if(a==='sendAssistantTrial')return sendAssistantTrial();
  if(a==='resetAssistantTrial')return resetAssistantTrial();
  if(a==='newCampaignPrep')return newCampaignPrep();
  if(a==='loadCampaignPreparations')return loadCampaignPreparations();
  if(a==='openCampaignPrep')return openCampaignPrep(el.dataset.preparation);
  if(a==='addCampaignPrepAd')return addCampaignPrepAd();
  if(a==='removeCampaignPrepAd')return el.closest('.campaignPrepAd').remove();
  if(a==='saveCampaignPrep')return campaignPrepRequest('save');
  if(a==='reviewCampaignPrep')return campaignPrepRequest('review');
  if(a==='exportCampaignPrep')return exportCampaignPrep();
  if (a === 'savePlanCaption') return savePlanCaption(Number(i));
  if (a === 'approveItem') return approveItem(window._planItems[Number(i)]);
  if (a === 'approveAndSchedule') return approveAndSchedule();
  if (a === 'verifyPayment') return verifyPayment(lastOrders[Number(i)]?.id, el.dataset.act);
  if (a === 'confirmOrderUnpaid') return confirmOrder(true);
  if (a === 'discardDraft') return discardDraft();
  if(a==='reloadOrderList')return loadOrders();if(a==='loadMoreOrderList')return loadOrders(true);
  if (a === 'reviseOrderCard') return reviseOrderCard(Number(el.dataset.idx));
  if (a === 'cancelOrderCard') return cancelOrderCard(Number(el.dataset.idx));
  if (a === 'toggleOrderDetails') return toggleOrderDetails(Number(i));
  if (a === 'toggleCustomerOrders') return toggleCustomerOrders(Number(i));
  if (a === 'loadMoreCustomers') return loadCustomers(custNextCursor);
  if (a === 'loadMoreCustOrders') { const cx = el.closest('[id^="cx"]'); return loadMoreCustOrders(cx ? cx.dataset.phone : '', el); }
  if (a === 'saveMerchantMethods') return saveMerchantMethods();
  if (a === 'savePayInstructions') return savePayInstructions();
  if (a === 'saveAutoPolicy') return saveAutoPolicy();
  if (a === 'newOrder') return newOrder();
  if (a === 'navScroll') return navScroll();
  if (a === 'toggleDrawer') return toggleDrawer();
  if (a === 'saveAiModule') return saveAiModule(el.dataset.module);
  if (a === 'saveNabihPrompt') return saveNabihPrompt();
  if (a === 'editCatalogProduct') return editCatalogProduct(Number(i));
  if (a === 'saveCatalogProduct') return saveCatalogProduct();
  if (a === 'cancelCatalogEdit') { editingProduct=null;return renderProductEditor(); }
  if (a === 'salesAssist') return salesAssist();
  if (a === 'bookingAssist') return bookingAssist();
  if (a === 'runInference') return runInference();
  if (a === 'infToOrder') return infToOrder(Number(i));
  if (a === 'infToBooking') return infToBooking(Number(i));
  if (a === 'prepareLocalSales') return prepareLocalSales(el.dataset.id);
  if (a === 'confirmObStep') return confirmObStep(el.dataset.step, el.dataset.done !== 'false');
  if (a === 'dismissOnboarding') return dismissOnboarding();
  if (a === 'saveMockPublishPolicy') return saveMockPublishPolicy();
  if (a === 'enqueueMockPublish') return enqueueMockPublish();
  if (a === 'runMockPublish') return runMockPublish();
  const fn = { newManualPost, saveManualPost, exportCatalog, downloadCatalogTemplate, previewCatalogImport, commitCatalogImport, doLogin, doSignup, doChangePassword, logout, doTopup, doInvite, addProduct, makeSummary, confirmOrder, simulateInbound, suggestReply, genPlan, createChannel }[a];
  if (fn) fn();
});

if (token && tenantId) enterDash();

/* ==== غلاف وان نيست: تبديل العرض، اللغة، الوضع، ومعاينة هيكلية ==== */
// درج أقسام الجوال (الجولة 61): يُفتح من زر ☰ ويُغلق بزر ✕ داخله أو بالخلفية أو Escape أو باختيار قسم.
// عند الفتح ينتقل التركيز لداخل الدرج، وعند الغلق يعود لزر الفتح، مع aria-expanded للقارئات.
// غلق الدرج بحالة سليمة دائمًا: يحدّث aria-expanded وينقل التركيز لهدف مرئي، ولا يتركه داخل تنقّل مخفي.
function setDrawer(open, focusEl) {
  document.body.classList.toggle('drawerOpen', open);
  const burger = $('navBurger');
  if (burger) burger.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) { const c = $('drawerClose'); if (c && c.focus) c.focus(); }
  else { const t = focusEl || burger; if (t && t.focus) t.focus(); }
}
function toggleDrawer() { setDrawer(!document.body.classList.contains('drawerOpen')); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('drawerOpen')) toggleDrawer(); });
let currentNabihScope='overview',contextLoad=0;
const CONTEXT_NAMES={overview:['الرئيسية','Home'],inbox:['الرسائل','Messages'],comments:['التعليقات','Comments'],orders:['الأوردرات','Orders'],products:['المنتجات','Products'],ads:['الإعلانات','Ads'],calendar:['الجدولة','Scheduling'],content:['المحتوى','Content'],automation:['الأتمتة','Automation'],settings:['الإعدادات','Settings'],bookings:['الحجوزات','Bookings'],customers:['العملاء','Customers'],linking:['الربط','Connections']};
function contextMarkup(scope){const en=hdRoot.lang==='en',name=CONTEXT_NAMES[scope][en?1:0];return `<details class="nabihContext" data-nabih-scope="${scope}"><summary><span class="nabihMark" aria-hidden="true"><img src="/brand/nabih-mascot.png" alt=""></span> ${en?'Nabih':'نبيه'} · ${name}</summary><p class="mut small">${en?'Extra instructions Nabih follows when he writes replies for this section. Leave empty if you do not need them. Saving needs settings access.':'تعليمات إضافية بيمشي عليها نبيه لما يكتب ردود الاقسام دي. سيبها فاضية لو مش محتاج. الحفظ يحتاج صلاحية الإعدادات.'}</p><textarea data-context-input rows="3" maxlength="2000" aria-label="${en?'Section instructions':'تعليمات القسم'}" disabled></textarea><button data-action="saveContextInstructions" data-scope="${scope}" disabled>${en?'Save instructions':'حفظ التعليمات'}</button><p class="mut small" data-context-status></p></details>`;}
function mountNabihContext(v){
 if(!CONTEXT_NAMES[v]||!['inbox','content'].includes(v))return;currentNabihScope=v;const view=$('view-'+v);if(!view)return;
 let block=view.querySelector('.nabihContext');if(!block){view.insertAdjacentHTML('afterbegin',contextMarkup(v));block=view.querySelector('.nabihContext');block.addEventListener('toggle',()=>{if(block.open)loadContextInstructions(v);});if(v==='inbox'||v==='comments'){const b=document.createElement('button');b.type='button';b.className='ghost';b.dataset.action='showView';b.dataset.view='assistant';b.textContent=hdRoot.lang==='en'?'Open assistant settings':'افتح إعدادات المساعد';block.append(b);}}
}
async function loadContextInstructions(scope){
 const block=document.querySelector(`[data-nabih-scope="${scope}"]`);if(!block)return;const gen=++contextLoad,auth=authGen,tenant=tenantId,input=block.querySelector('textarea'),button=block.querySelector('button'),statusEl=block.querySelector('[data-context-status]');input.disabled=true;button.disabled=true;input.value='';
 const res=await api(`/api/tenants/${tenant}/context-instructions/${scope}`);if(auth!==authGen||tenant!==tenantId||gen!==contextLoad)return;
 if(res.status!==200){statusEl.textContent=hdRoot.lang==='ar'?'تعذّر تحميل التعليمات أو صلاحية الإعدادات غير متاحة.':'Could not load instructions or Settings access is missing.';return;}
 input.value=res.data.instruction;input.disabled=false;button.disabled=false;
 statusEl.textContent=hdRoot.lang==='ar'?(res.data.activeGeneration?'تُضاف لنبرة المسودات المتاحة في هذا القسم. لا تغيّر التأكيد أو الدفع أو صلاحيات الإرسال.':'تُحفظ كتفضيلات للقسم. التوليد التلقائي لهذه الشاشة غير موصول بعد، ولا تُنفّذ أي إجراء.'):(res.data.activeGeneration?'Applied to available draft generation. Cannot change confirmation, payment or sending authority.':'Saved as section preferences. Automatic generation for this screen is not connected and no action is executed.');
}
async function saveContextInstructions(scope){
 const block=document.querySelector(`[data-nabih-scope="${scope}"]`);if(!block)return;const button=block.querySelector('button'),auth=authGen,tenant=tenantId;button.disabled=true;
 const res=await api(`/api/tenants/${tenant}/context-instructions/${scope}`,{method:'PUT',body:JSON.stringify({instruction:block.querySelector('textarea').value})});
 if(auth!==authGen||tenant!==tenantId)return;button.disabled=false;block.querySelector('[data-context-status]').textContent=res.status===200?(hdRoot.lang==='ar'?'اتحفظت تعليمات القسم.':'Section instructions saved.'):(res.data.error||tr('errGeneric'));
}
function showView(v) {
 if(v==='ads'&&tenantId){loadStudioBriefs();loadCampaignPreparations();if(typeof adsOnShow==='function')adsOnShow();}
  mountNabihContext(v);
  if(v!=='account')for(const id of ['apCurrent','apNew','apConfirm'])if($(id))$(id).value='';
  const wasDrawerOpen = document.body.classList.contains('drawerOpen');
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('hidden', el.id !== 'view-' + v));
  if (v === 'settings' && tenantId) loadSettings();
  if (v === 'assistant' && tenantId) loadAssistant();
  if (v === 'onboarding' && tenantId) loadOnboarding();
  if(v==='calendar'&&tenantId){ if(!$('calMonth').value)$('calMonth').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Africa/Cairo'}).slice(0,7);loadContentCalendar(); }
  if (v === 'content' && tenantId) loadMockPublish();
  if (v === 'overview' && tenantId) {
    loadOnboarding();
    // الجولة 88: فتح النظرة العامة يحدّث بياناتها — لا إحصائيات قديمة من آخر تحميل.
    loadOrders(); loadConversations(); loadStockAlerts(); refreshBalance(); loadComments();
  }
  if (v === 'help') renderHelp();
  if (v === 'customers' && tenantId) loadCustomers();
  if (v === 'comments' && tenantId){loadComments();loadCommentWorkflow();}
  if (v === 'inbox' && tenantId) loadConversations();
  if (v === 'automation' && tenantId) { loadAutoRules(); if (window.loadBudgetRules) loadBudgetRules(); }
  if (v === 'bookings' && tenantId) loadBookingsView();
  if (v === 'account' && tenantId) loadUsageStatement();
  const navView = ({customers:'orders',bookings:'calendar',onboarding:'settings',help:'settings'})[v] || v;
  document.querySelectorAll('.navItem[data-view]').forEach((el) => el.classList.toggle('on', el.dataset.view === navView));
  const nav = document.querySelector('.navItem[data-view="' + v + '"]');
  if (nav && nav.scrollIntoView) { try { nav.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); } catch { nav.scrollIntoView(); } }
  if (wasDrawerOpen) {
    const heading = document.querySelector('#view-' + v + ' h1, #view-' + v + ' h2');
    if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    setDrawer(false, heading || null);
  }
  hdNavFade();
}

// إظهار طرفي تمرير شريط الأقسام على الجوال: تظليل متدرّج حسب وجود محتوى خارج الإطار
const hdNavEl = document.querySelector('.sideNav');
function hdNavFade() {
  if (!hdNavEl) return;
  const el = hdNavEl;
  const max = el.scrollWidth - el.clientWidth;
  const pos = Math.abs(el.scrollLeft);
  el.classList.toggle('canPrev', pos > 2);
  el.classList.toggle('canNext', pos < max - 2);
  const cue = $('navCueNext');
  if (cue) cue.classList.toggle('show', pos < max - 2);
}
function navScroll() { if (hdNavEl) hdNavEl.scrollBy({ left: -hdNavEl.clientWidth * 0.8, behavior: 'smooth' }); }
if (hdNavEl) {
  hdNavEl.addEventListener('scroll', hdNavFade, { passive: true });
  addEventListener('resize', hdNavFade);
  hdNavFade();
}

const HD_I18N = {
  ar: {
    advancedSummary:'إعدادات متقدمة: تعليمات مخصصة وحدود الأمان',manualOrderSum:'+ سجّل أوردر بنفسك (جاي من تليفون أو واتساب)',ordersExplain:'هنا كل أوردراتك في مكان واحد: اللي نبيه سجّلها من المحادثات واللي سجلتها أنت. الصفحة الرئيسية بتعرض آخر ٥ بس.',trialInstrLabel:'تعليمات التجربة (اختياري)',trialInstrPh:'أنت مساعد تجريبي',trialToInbox:'افتح المحادثات',inboxFilterHint:'«محتاجين ردك» = محادثات نبيه جهّز لها رد مستني موافقتك. «المفتوحة» = كل المحادثات الشغالة. «المقفولة» = اللي خلصت.',assistantTrialTitle:'جرّب ردود نبيه محليًا',assistantTrialScope:'اختبر رسالة كأنك عميل باستخدام الكتالوج والإعدادات المحفوظة. قالب ثابت وليس ذكاء اصطناعي حي. لا تُحفظ المحادثة ولا يُنشأ أوردر ولا تُخصم نقاط. لا تدخل بيانات عميل حقيقية.',assistantTrialLabel:'رسالة تجريبية',assistantTrialSend:'جرّب الرد المحلي',assistantTrialReset:'ابدأ تجربة جديدة',
    inboxSearchLabel:'ابحث في المحادثات المحمّلة',inboxOpen:'المفتوحة',inboxResolved:'المقفولة محليًا',inboxDrafts:'محتاجين ردك',inboxAssistantSettings:'إعدادات نبيه والبرومبتات',inboxFilterScope:'البحث والفلاتر في الصفحات المحمّلة فقط. الملاحظة الداخلية وقفل المحادثة لا يرسلان ردًا للعميل.',inboxChoose:'اختار محادثة عشان تشوفها.',inboxNoteLabel:'ملاحظة داخلية لفريق المتجر، ليست رسالة للعميل',inboxSaveNote:'احفظ الملاحظة الداخلية',
    editServicePrice:'تعديل اسم وسعر ومدة الخدمة',editProduct:'تعديل الاسم والسعر والمخزون',saveProduct:'حفظ القيم المعروضة',cancelProductEdit:'إلغاء التعديل',editProductNote:'تعديل الكتالوج المحلي فقط. راجع القيم قبل الحفظ، لا يغير أسعار الطلبات ولا فترات الحجوزات المسجلة. الخانات الجديدة تستخدم المدة الجديدة، ولا يزامن متجرًا خارجيًا.',editValuesRequired:'أدخل القيم المطلوبة قبل الحفظ.',productUpdated:'تم تحديث المنتج المحلي.',
    ciExport:'تصدير السلع الحالية CSV',ciExportScope:'السلع النشطة فقط، حتى 200. الخدمات لا تدخل الملف. الأسماء المكررة أو غير الآمنة توقف التصدير بلا تغيير.',ciExportDone:'جهزنا ملف {n} سلعة. الخدمات المستبعدة: {s}. ليس نسخة احتياطية كاملة.',
    pKindLabel:'النوع',pTitlePh:'اسم المنتج',pTitleEx:'مثال: تيشيرت قطن',pPricePh:'السعر (جنيه)',pStockPh:'المخزون',pDurationPh:'مدة الخدمة (دقيقة)',ciTitle:'أضف كتالوجك من CSV', ciDesc:'منتجات سلع بالجنيه فقط، حتى 200 صف. راجع المعاينة قبل الإضافة. لا تعديل لمنتج موجود ولا ربط بمتجر خارجي. للخدمات استخدم نموذج الإضافة.',ciTemplate:'تحميل نموذج CSV',ciFile:'اختر ملف CSV بترميز UTF-8',ciPaste:'أو الصق محتوى الملف',ciPreviewBtn:'معاينة بدون إضافة',ciCommitBtn:'تأكيد إضافة المنتجات المعروضة',ciReview:'راجع {n} منتج. المعاينة صالحة 15 دقيقة في الجلسة الحالية.',ciRow:'المخزون {s} · حد التنبيه {t}',ciReady:'معاينة فقط، لم يُضف أي منتج بعد.',ciDone:'تمت إضافة {n} منتج للكتالوج المحلي.',ciSize:'الحد الأقصى للملف 100 كيلوبايت.',ciLoaded:'تمت قراءة الملف. اضغط معاينة لمراجعته.',ciUnverified:'نتيجة الحفظ غير متحققة. أعد تحميل المنتجات قبل المحاولة.',
    brand: '<img class="oneNestSymbol green" src="/brand-onenest/symbol-green.png" alt=""><img class="oneNestSymbol ivory" src="/brand-onenest/symbol-ivory.png" alt=""><span class="oneNestWord" dir="ltr">OneNest</span>',
    authSub: 'كل أعمالك بتكبر في مكان واحد',
    tabLogin: 'تسجيل الدخول', tabSignup: 'حساب جديد', loginBtn: 'دخول', signupBtn: 'إنشاء الحساب',
    cpNote: 'حساب مُوفَّر: تغيير كلمة السر المؤقتة إجباري قبل أي استخدام.', cpBtn: 'تغيير كلمة السر والمتابعة',
    convMore:'تحميل محادثات أقدم',convReload:'إعادة تحميل الأحدث',convLoadedScope:'المحمّل {n} محادثة حسب تاريخ الإنشاء. الجديد يظهر بإعادة التحميل، وآخر رسالة تعكس وقت القراءة، وليست عدد كل المحادثات.',orderMore:'تحميل أوردرات أقدم',orderReload:'إعادة تحميل الأحدث',orderLoadedScope:'المحمّل {n} أوردر. الجديد يظهر بعد إعادة التحميل، وحالات الأوردرات تعكس وقت كل قراءة. الملخصات تعتمد على المحمّل فقط.',fixtureReviewLink: 'مراجعة كتالوج محلي تجريبي (للمالك فقط)', vOnboarding: 'تهيئة المتجر', vOverview: 'الرئيسية',pointsUnit:'نقطة',homeStoreChoicePending:"اختيارك ظاهر هنا للتجهيز. الربط المباشر والمزامنة لهذه المنصة لم يكتمل تنفيذهما بعد، ولا يتم حفظ مفتاح أو فتح حسابك من هنا.",homeApiTitle:"ربط موقع عبر API",homeApiScope:"ويبهوك وارد متاح تقنيًا",homeApiNote:"يمكنك إنشاء قناة ويبهوك لاستقبال بيانات من نظامك، بمفتاح سرّي يظهر مرة واحدة. هذا ليس مزامنة متجر كاملة أو إذن إرسال. لا تدخل مفاتيح API في المحادثة.",homeSimMessenger:'ماسنجر محاكى',homeSimWhatsapp:'واتساب محاكى',calMonth:"الشهر",calReload:"عرض الشهر",calScope:"أوقات الجدولة المسجلة بتوقيت القاهرة. يعرض حتى ٢٠٠ عنصر لهذا الشهر، وليس سجل نشر على المنصات.",calLoading:"تحميل الجدولة المحلية...",calFailed:"تعذر التحقق من الجدولة. لم تُعرض بيانات قديمة.",calLocalItem:"جدولة محلية فقط",calEmpty:"مفيش بوستات متجدولة في الفترة اللي بتشوفها.",calTruncated:"يعرض أول ٢٠٠ عنصر فقط لهذا الشهر. راجع الخطط من قسم المحتوى.", homeWebhookSource:'ويبهوك وارد — المنصة غير محددة',homeLocalSource:'محاكاة محلية — ليست رسالة منصة',
homeConnectTitle:"اربط منصاتك ومتجرك",homeConnectIntro:"ابدأ من هنا لربط الحسابات مباشرة. إعداد ويبهوك تقني سابق منفصل، ولا تثبت هذه البطاقات حالته.",homeNotConnected:"ربط مباشر غير متاح",homeSetup:"إعداد الربط",homeProviderPending:"الربط المباشر غير متاح في هذه النسخة بعد. لا يتم فتح حسابك أو استيراد رسائلك من هذه البطاقة.",homeProviderNeeds:"يلزم استكمال تكامل المنصة واعتماد تطبيقها، ثم تسجيل الدخول واختيار الحساب والصلاحيات. قناة المحاكاة أو الويبهوك ليست ربطًا بهذه المنصة.",homeStoreTitle:"ربط المتجر الإلكتروني",homeStorePending:"كتالوجك وأوردراتك المحلية متاحة. مزامنة المتجر الخارجي تحتاج تكاملًا واعتمادات وإعدادًا منفصلًا، ولم تعمل بمجرد التسجيل.",homeAdvanced:"خيارات تقنية وتجربة محلية",homeAdvancedNote:"قد تكون لديك قناة ويبهوك مهيأة تقنيًا. راجع القنوات أدناه؛ هذا لا يعني ربطًا مباشرًا أو تفويض إرسال. المحاكاة ليست قناة حقيقية.",homeAdvancedOpen:"إدارة الويبهوك والمحاكاة", vInbox: 'محادثة', vOrders: 'الأوردرات', vProducts: 'المنتجات',
    vContent: 'المحتوى', vLinking: 'الربط', vAssistant: 'المساعد', vSettings: 'الإعدادات', vAccount: 'الحساب',
    balance: 'رصيد نقاط المتجر',
    balanceNote: 'رصيدك لدى المنصة لاستخدامات المتجر — مستقل تمامًا عن مدفوعات العملاء على الأوردرات.',
    docTitle: 'OneNest | وان نيست',
    burgerAria: 'فتح قائمة الأقسام', drawerCloseAria: 'إغلاق قائمة الأقسام', navCueAria: 'أقسام إضافية', tenantSelAria: 'اختيار المتجر',
    previewBadge: 'معاينة هيكلية — بيانات تجريبية',
    obSetup: 'تهيئة متجرك', obGuide: 'إرشاد فقط، لا يقيّد أي قسم', obContinue: 'أكمل التهيئة',
    statOrders: 'أوردر', statConvs: 'محادثة محمّلة', statAlerts: 'تنبيه مخزون جديد', statBalance: 'رصيد نقاط المتجر', statSales: 'مبيعات مسجلة',
    allSections: 'كل الأقسام', latestOrders: 'آخر ٥ أوردرات', latestConvs: 'أحدث المحادثات', latestComments: 'أحدث التعليقات',
    cmOv: 'كومنتات المحاكاة المسجلة هتظهر هنا — المحاكاة موسومة وليست ربطًا حقيقيًا بميتا.', allLink: 'الكل', allOrdersLink: 'كل الأوردرات',
    ovPeriodsAria: 'فترة الإحصائيات', pToday: 'اليوم', p7d: '٧ أيام', p30d: '٣٠ يوم', pAll: 'الكل',
    ovPeriodNote: 'الأرقام من البيانات المحمّلة حسب الفترة المختارة، وليست إجمالي السجل. القوائم أسفل تعرض الأحدث من المحمّل بغض النظر عن الفترة.',
    insWd: 'الأحد|الإثنين|الثلاثاء|الأربعاء|الخميس|الجمعة|السبت', insWeek: 'الأوردرات حسب اليوم', insHeat: 'أوقات الذروة (اليوم × الساعة، كل ٤ ساعات)', 
    insTitle: 'تحليل سريع للأوردرات', insNote: 'محسوب من الأوردرات المحمّلة دلوقتي. الأرقام بتعكس الأوردرات اللي ظاهرة بس.', insEmpty: 'مفيش أوردرات لسه عشان نحللها.', insAov: 'متوسط الأوردر', insCancel: 'نسبة الملغي', insLast7: 'مبيعات آخر ٧ أيام', insMix: 'توزيع حالات الأوردرات', insTop: 'أعلى المنتجات مبيعًا',
    chartTitle: 'المبيعات المسجلة — آخر ١٤ يوم', chartNote: 'محسوبة من الأوردرات المسجلة المحمّلة، بدون الملغاة.', chartEmpty: 'لا مبيعات مسجلة في الفترة دي بعد.',
    needYou: 'محتاجينك دلوقتي', needYouEmpty: 'مفيش حاجة مستنياك — أي حاجة محتاجة منك نظرة هتظهر هنا.',
    needYouStock: '{n} تنبيه مخزون جديد مستني نظرتك', needYouPay: '{n} تحويل مستني مراجعتك', drawerBalanceLbl: 'الرصيد',
    vComments: 'التعليقات', vAds: 'الإعلانات', vCalendar: 'تقويم المحتوى', vBookings: 'الحجوزات', vAutomation: 'الأتمتة', vHelp: 'المساعدة',
    notifAria: 'التنبيهات', adsNew: 'حملة جديدة', chActive: 'فعالة', chInactive: 'موقوفة', vAccountAria: 'الحساب',
    cmTitle: 'الكومنتات', cmNote: '(أحداث محاكاة موسومة — لا ربط حقيقي بصفحات ميتا بعد)', cmSimBtn: 'محاكاة تعليق وارد (تجريبي — ليس تعليقًا حقيقيًا)',
    cmEmpty: 'لا كومنتات بعد — سجّل محاكاة تعليق وارد للتجربة.', cmOpen: 'مفتوح', cmResolved: 'اترد عليه (محاكاة)',
    cmNeedsReply: 'محتاجين رد',
    cmResolvedFilter: 'اترد عليهم محليًا',
    cmAllFilter: 'الكل',
    cmReload: 'إعادة التحميل',
    cmAllChannels: 'كل القنوات التجريبية',
    cmFbTest: 'فيسبوك تجريبي',
    cmIgTest: 'إنستجرام تجريبي',
    cmTryFake: 'جرّب تعليق ببيانات وهمية',
    cmPostRef: 'مرجع المنشور المحلي',
    cmName: 'الاسم',
    cmText: 'نص التعليق',
    cmChannel: 'القناة',
    cmTopLevel: 'تعليق أساسي',
    cmRecordFake: 'سجّل التعليق التجريبي وطبّق القواعد',
    cmFilterAria: 'فلتر التعليقات',
    cmSuperseded: 'مسودة متجاوزة، لا تعتمد',
    cmPrivateLocal: 'خاص، محلي فقط',
    cmPublicLocal: 'علني، محلي فقط',
    cmMappedContext: 'ربط منشور تجريبي محفوظ',
    cmManualContext: 'سياق منتج اختاره التاجر للاختبار',
    cmContextPrice: 'سعر المسودة {price} جنيه. ليس ربط منشور حقيقي.',
    cmAvailableAfter: 'متاح للمراجعة بعد {date}، أعد التحميل وقتها',
    cmApprovePrivate: 'اعتماد خاص محليًا، لا إرسال',
    cmFakeSource: 'مصدر مصطنع: تجربة إشعار، الحساب والتوقيع غير موثّقين من ميتا.',
    cmRegenerate: 'جهّز ردودًا جديدة بالقواعد وربط المنشور الحالي',
    cmOldPreserved: 'الردود السابقة تظل محفوظة. لا رسالة خارجية، ولا إعادة بعد اعتماد محلي.',
    cmKind: 'نوع المسودة',
    cmPublicDraft: 'رد علني محلي',
    cmPrivateDraft: 'رسالة خاصة محلية، لا إرسال',
    cmNoMatch: 'مفيش تعليقات مطابقة للفلتر.',
    studioShellTitle: 'استوديو تجهيز الإعلان',
    studioShellLocal: 'محلي يدوي، لا ذكاء اصطناعي حي',
    studioShellIntro: 'احفظ موجز المنتج، حضّر قوالب نصية ثابتة وعدّلها واعتمدها مرحلة مرحلة. لا تحليل صور ولا صوت أو فيديو أو صور مولدة، لا خصم نقاط، ولا إطلاق حملة أو إرسال خارجي.',
    studioShellNew: 'موجز جديد',
    studioShellReload: 'إعادة تحميل',
    campaignShellTitle: 'تحضير حملة للمراجعة فقط',
    campaignShellIntro: 'رتّب نصوصك اليدوية وروابط الوسائط في مجموعات. الروابط لا تُجلب أو تُرفع. أسماء الحساب والحملة تسميات غير موثّقة. لا ذكاء اصطناعي ولا إطلاق ولا إنفاق.',
    campaignShellNew: 'تحضير جديد',
    campaignShellClose: 'أغلق محرر التحضير، يترك غير المحفوظ',
    campaignShellOffline: 'الحملات الحية غير موصولة',
    campaignShellOfflineIntro: 'الحسابات الإعلانية، رفع الوسائط، الميزانيات والإطلاق الحي غير متاحة هنا. تصدير النص المعتمد لا ينشره ولا يوافق على إنفاق.',
    cmDraft: 'مسودة', cmDraftAuto: 'مسودة آلية', cmPosted: 'نُشر محليًا (محاكاة)', cmReplyPh: 'اكتب مسودة رد…', cmReplyRequired: 'اكتب نص الرد الأول',
    cmTruncated: 'يُعرض أحدث ٥٠ تعليقًا فقط — توجد تعليقات أقدم غير معروضة حاليًا.',
    cmLoaded:'المحمّل: {count}',cmLoadedTruncated:'المحمّل: {count}، أحدث 50 فقط',cmApprovalUnknown:'الاعتماد السابق قد يكون تم محليًا. راجع الحالة الحالية قبل أي محاولة جديدة.',cmApprovalReview:'حمّل الحالة الحالية لهذا الرد',cmApprovalRetry:'راجعت المسودة الحالية، اعتمد محليًا الآن',cmApprovalObserved:'الحالة الحالية تؤكد أن الرد معتمد محليًا. لا إرسال خارجي.',cmApprovalReviewReady:'المسودة ما زالت غير معتمدة في الحالة المحمّلة. تقدر تختار اعتمادها محليًا الآن.',cmDraftSavedRefreshFailed:'اتحفظت مسودة الرد، لكن تعذّر تحديث التعليقات. أعد التحميل لمراجعتها. لا إرسال خارجي.',cmPostSavedRefreshFailed:'اتعتمد الرد محليًا، لكن تعذّر تحديث التعليقات. أعد التحميل للمراجعة. لا إرسال خارجي.',cmRefreshOldVisible:'تعذّر تحديث التعليقات. التعليقات السابقة والنصوص غير المحفوظة ما زالت ظاهرة، وليست حالة مؤكدة حديثًا.',cmRefreshCleared:'تعذّر التحقق من التعليقات. تم مسح البيانات القديمة.',cmReplyNewIntent:'اكتب مسودة جديدة مستقلة. الرد السابق قد يكون محفوظًا؛ راجع الردود قبل حفظ نص جديد.',cmReplyReviewUnknown:'الرد السابق قد يكون محفوظًا. إعادة التحميل تعرض الحالة فقط، ولا تعني أن الحفظ لم يتم.',cmReplyStartNew:'راجعت الردود، ابدأ مسودة جديدة فارغة',cmReplyUnknown:'النتيجة غير مؤكدة. أعد تحميل التعليقات قبل المحاولة. لا إرسال خارجي.',cmReplyInvalid:'نص الرد غير صالح. استخدم نصًا من 1 إلى 2000 حرف.',cmReplyForbidden:'صلاحياتك لا تسمح بحفظ الرد أو اعتماده.',cmReplyChanged:'التعليق أو المسودة اتغيروا. أعد تحميل التعليقات وراجع قبل المحاولة.',cmDraftBtn: 'حفظ مسودة الرد', cmPostBtn: 'اعتماد ونشر (محاكاة)', cmChanFb: 'فيسبوك محاكى', cmChanIg: 'إنستجرام محاكى',
    cmSimPost: 'منشور تجريبي — هودي شتوي', cmSimCommenter: 'معلّق محاكى', cmSimBody: 'الهودي ده متوفر بأي ألوان؟',
    cmSimDone: 'سُجلت محاكاة تعليق وارد (موسومة، ليست حقيقية).', cmDraftDone: 'اتحفظت مسودة الرد.', cmPostDone: 'اتنشر الرد محليًا (محاكاة) — لا إرسال خارجي.',
    adsTitle: 'الإعلانات', adsSoon: 'لسه مش متاح', adsDesc: 'إدارة حملات ميتا لسه مش متنفذة — لا حسابات إعلانية مربوطة ولا إنفاق حقيقي ممكن من هنا دلوقتي. لما تتنفذ هتلاقي الحملات والمصروف والنتايج هنا.',
    calUpcoming:'البوستات الجاية',calNoUpcoming:'مفيش بوستات جاية لسه. اكتب بوست وحدد له وقت وهيظهر هنا.',calWeekBtn:'أسبوع',calMonthBtn:'شهر',calExplain:'التقويم بيوريك كل بوست في يومه. دوس على أي بوست تفتحه.', calTitle: 'تقويم المحتوى', calDesc: 'هنا بتشوف البوستات اللي حددت لها وقت نشر، على تقويم الشهر. النشر لسه تجريبي ومبيتبعتش لأي منصة.', calGoContent: '+ اكتب بوست جديد',
    auTitle: 'التنبيهات والقواعد', auStockH: 'تنبيهات المخزون', auStockD: 'شغالة: بتتولد تلقائيًا لما مخزون منتج يوصل للحد اللي بتحدده.', auAutoH: 'التأكيد التلقائي للأوردرات', auAutoD: 'قواعد السقف والتأكيد التلقائي بتتظبط من الإعدادات.', auGo: 'افتح',
    auCmH: 'قواعد مسودات ردود الكومنتات', auCmD: '(القاعدة تُنشئ مسودة فقط — الاعتماد والنشر المحلي فعل بشري صريح، ولا يُرسل شيء خارجيًا)',
    auRName: 'اسم القاعدة', auRMatch: 'نص المطابقة في التعليق', auRTpl: 'قالب مسودة الرد', auRAdd: 'إضافة قاعدة',
    auNoRules: 'لا قواعد بعد — أضف قاعدة لتوليد مسودات ردود تلقائية على التعليقات المطابقة.', auAdded: 'اتضافت القاعدة.',
    auOn: 'تفعيل', auOff: 'إيقاف', auFires: 'أُطلقت {n} مرة',
    bkTzH: 'أكّد منطقتك الزمنية أولًا', bkTzD: 'الحجوزات والخانات تعتمد على منطقتك الزمنية — لا نفترضها صامتين. اخترها وأكّدها مرة واحدة (تقدر تغيّرها لاحقًا).',
    bkTzLbl: 'المنطقة الزمنية', bkTzBtn: 'تأكيد المنطقة الزمنية', bkTzDone: 'اتأكدت المنطقة الزمنية.', bkTzShort: 'أكّد المنطقة الزمنية من الأعلى لعرض الخانات.', bkTzNoPerm: 'تأكيد المنطقة الزمنية يحتاج صلاحية الإعدادات — اطلب من مسؤول الإعدادات تأكيدها.',
    bkTitle: 'حجوزات الخدمات', bkSim: '(بيانات مسجلة محليًا — لا تأكيد ولا تذكير يُرسل للعميل)',
    bkService: 'الخدمة', bkNoService: 'لا خدمات بعد — أضف منتجًا بنوع «خدمة» من قسم المنتجات.',
    bkSvcInfoFmt: 'المدة {d} دقيقة · السعة {c} لكل خانة · المنطقة {tz}',
    bkAvH: 'مواعيد التوافر الأسبوعية', bkAvDay: 'اليوم', bkAvFrom: 'من', bkAvTo: 'إلى', bkAvAdd: 'أضف نافذة',
    bkAvEmpty: 'لا نوافذ توافر بعد — أضف نافذة لتظهر الخانات.', bkDel: 'احذف',
    bkBoH: 'فترات الإغلاق (إجازات/استثناءات)', bkBoFrom: 'من', bkBoTo: 'إلى', bkBoWhy: 'السبب', bkBoAdd: 'أضف إغلاقًا',
    bkBoEmpty: 'لا فترات إغلاق.', bkBoTzNote: 'الأوقات تُفسَّر بمنطقتك الزمنية المؤكدة لا بمنطقة الجهاز. وقت غير موجود بسبب التوقيت الصيفي يُرفض برسالة، والوقت المكرر يُحجز في وقوعه الأول.',
    bkResH: 'الموارد (دكاترة/موظفون/غرف)', bkResName: 'اسم المورد', bkResNamePh: 'د. أحمد', bkResAdd: 'أضف موردًا', bkResEmpty: 'لا موارد بعد — بلا موارد تعمل الخدمة بمسرب ضمني واحد.', bkResRequired: 'اكتب اسم المورد أولًا.', bkResOff: 'معطَّل', bkResDeactivate: 'تعطيل', bkResActivate: 'تفعيل', bkResDeactWarn: 'عُطّل المورد — تنبيه: له {n} حجزًا قادمًا لم يُلغَ تلقائيًا. راجعها من القائمة.', bkResLbl: 'المورد', bkResAuto: 'تعيين تلقائي (أول مورد متاح)', bkScopeLbl: 'النطاق', bkScopeAll: 'كل الموارد', bkBoOff: 'إيقاف', bkBoOn: 'تفعيل', bkBoRequired: 'حدد بداية ونهاية فترة الإغلاق',
    bkSlotsH: 'الخانات المتاحة (محسوبة لحظيًا)', bkSlotsEmpty: 'لا خانات متاحة في نافذة الحجز الحالية — راجع التوافر والإغلاقات.',
    bkFormH: 'تسجيل حجز على الخانة المختارة', bkName: 'اسم العميل', bkPhone: 'الهاتف', bkCreateBtn: 'سجّل الحجز',
    bkCreated: 'اتسجل الحجز (محلي — لا إشعار يُرسل للعميل).', bkRemaining: 'متبقٍ {n}',
    bkListH: 'الحجوزات المسجلة', bkListEmpty: 'لا حجوزات بعد.',
    bkStPending: 'بانتظار التأكيد', bkStConfirmed: 'مؤكد', bkStCompleted: 'تم', bkStNoShow: 'لم يحضر', bkStCanceled: 'ملغى',
    bkActConfirm: 'تأكيد', bkActCancel: 'إلغاء', bkActComplete: 'تم', bkActNoShow: 'لم يحضر', bkCancelWhy: 'سبب الإلغاء (اختياري):',
    bkD0: 'الأحد', bkD1: 'الاثنين', bkD2: 'الثلاثاء', bkD3: 'الأربعاء', bkD4: 'الخميس', bkD5: 'الجمعة', bkD6: 'السبت',
    helpTitle: 'المساعدة', helpStart: 'البداية وتهيئة المتجر', helpLink: 'ربط القنوات', helpProd: 'المنتجات والمخزون', helpOrd: 'الأوردرات والدفع', helpBal: 'الرصيد والشحن', helpAst: 'المساعد',
    inboxTitle: 'صندوق الوارد', inboxNote: 'بيئة تجريبية محلية · لا رسائل خارجية',
    simBtn: 'رسالة تجريبية جديدة',
    newOrder: 'أوردر جديد', fldProduct: 'المنتج', fldQty: 'الكمية', fldGov: 'المحافظة', fldName: 'اسم العميل', fldPhone: 'هاتف العميل',
    fldAddress: 'العنوان التفصيلي', fldLandmark: 'علامة مميزة (اختياري)', fldNotes: 'ملاحظات (اختياري)', fldPayment: 'طريقة الدفع',
    payCod: 'عند الاستلام', payVfc: 'فودافون كاش', payIp: 'إنستاباي', fldPayRef: 'مرجع التحويل (اختياري)',
    manualNote: 'التحويل اليدوي (فودافون كاش/إنستاباي): مرجع العميل ادعاء يُسجَّل فقط — تعليم «مدفوع» يتم منك وحدك بعد مراجعة حسابك.',
    calcSummary: 'احسب الملخص', ordersTitle: 'الأوردرات', alertsTitle: 'تنبيهات المخزون', productsTitle: 'المنتجات', addProduct: 'إضافة منتج',
    mpTitle: 'محاكي النشر المفوض', mpLocal: 'محلي فقط، لا إرسال',
    mpDesc: 'تفويض المالك لهذه المحاكاة لا يفعّل نشرًا حيًا. الطابور يحفظ نسخة النص، ويراجع النافذة والسقف والتفويض عند التنفيذ. لا يوجد عامل نشر خلفي أو اتصال بمنصة خارجية.',
    mpStart: 'بداية النافذة بتوقيت جهازك', mpEnd: 'نهاية النافذة بتوقيت جهازك، حتى 31 يومًا', mpCap: 'سقف المحاكاة في اليوم بتوقيت القاهرة (1..50)',
    mpEnabled: 'أفوّض المحاكاة المحلية فقط ضمن الحدود أعلاه', mpSave: 'حفظ تفويض المحاكاة',
    mpNote: 'كل حفظ يغيّر نسخة التفويض، فيبطل الطابور القديم. لا يُعاد جدولة المنفذ من نفس نسخة المحتوى.',
    mpPlan: 'معرّف الخطة المراد إدخالها في المحاكاة', mpEnqueue: 'إدخال الخطة في الطابور المحلي', mpRun: 'محاكاة المستحق الآن (لا يرسل شيئًا)',
    planTitle: 'المحتوى للمراجعة والجدولة', planNote: '(نصك اليدوي أو خطة تجريبية مولّدة · جدولة محلية، لا نشر خارجي)',
    manualPostInvalid:'اختار يوم صحيح واكتب نص لحد 8000 حرف.',manualPostConflict:'الطلب ده مرتبط بنص مختلف. أعد تحميل الخطط قبل المحاولة.',manualPostSignIn:'سجّل الدخول قبل حفظ المنشور.',manualPostForbidden:'صلاحياتك لا تسمح بحفظ المنشورات.',manualPostReviewLoadFailed:'تعذّر تحميل الخطط. الحفظ المؤكد لم يتغير. أعد التحميل للمراجعة.',manualPostSavedReviewUnavailable:'اتحفظ بدون نقاط، لكن تعذّر تحميل المراجعة. أعد تحميل الخطط لمراجعته.',manualPostNew:'منشور جديد بعد الحفظ',manualPostNewReady:'اكتب منشورًا جديدًا. الحفظ التالي طلب مستقل، حتى لو كررت النص واليوم.',manualPostTitle:'اكتب منشورك بدون توليد أو نقاط',manualPostScope:'نص من التاجر. يُحفظ للمراجعة ثم الجدولة المحلية الساعة6م بتوقيت القاهرة. لا نشر خارجي.',manualPostDay:'يوم المنشور',manualPostCaption:'نص المنشور',manualPostSave:'احفظ للمراجعة، بدون نقاط',manualPostMissing:'اختار اليوم واكتب نص المنشور.',manualPostSaved:'اتحفظ للمراجعة بدون نقاط. راجع النص واعتمده قبل الجدولة المحلية.',manualPostUnknown:'النتيجة غير مؤكدة. أعد تحميل الخطط قبل المحاولة.',
    genPlan: 'ولّد خطة الأسبوع (7 كابشنات × 0.2 نقطة بـسعر مبدئي مشتق)',
    chTitle: 'قنوات ويبهوك واردة وقنوات محاكاة محلية',
    chDesc: 'القناة العادية (ويبهوك وارد) تستقبل من نظام خارجي عبر نقطة نهاية بمفتاح سرّي يظهر مرة واحدة — احفظه في مكان آمن. قناة المحاكاة المحلية موسومة وتجريبية فقط: لا مفتاح لها ولا تستقبل شيئًا من الخارج — رسائلها التركيبية تُدخل محليًا من صندوق الوارد.',
    chCreate: 'إنشاء قناة', chList: 'القنوات الحالية', linkTitle: 'ربط صفحات التواصل والمتاجر الجاهزة',
    linkDesc: 'الربط المباشر بصفحات ميتا (ماسنجر/إنستجرام) وواتساب للأعمال والمتاجر الجاهزة لم يُنفَّذ بعد — يحتاج تطبيقات واعتمادات خارجية عند مزوّديها. قناة الويبهوك أعلاه هي المسار الحقيقي المتاح الآن.',
    obDesc: 'خطوات إرشادية لتجهيز المتجر — إتمامها لا يقيّد أي قسم. الخطوات المشتقة تتم بالفعل (إضافة منتج مثلًا) ولا تقبل تأشيرًا يدويًا.',
    obDismiss: 'إخفاء اللافتة للجميع',
    npTitle: 'المساعد — تعليمات نبيه (وكيل البيع)',
    npDesc: 'تعليماتك تُضاف فوق افتراضي المنصة وتخص متجرك فقط. حدود الأمان ثابتة من الكود ولا تتأثر بأي تعليمات: الأسعار والإجماليات من الكتالوج دائمًا، والتأكيد والدفع عبر بوابات مستقلة لا يغيّرها نص.',
    npLabel: 'تعليماتك المخصصة', npSave: 'حفظ التعليمات',
    platTitle: 'افتراضي المنصة (قراءة فقط)', platNote: 'يحرّره مالك المنصة من لوحته — يظهر هنا للشفافية.',
    safetyTitle: 'حدود الأمان الثابتة (لا تُحرَّر من أي واجهة)', delegTitle: 'مستوى التفويض',
    delegDesc: 'تفويض كامل ضمن حدودك أو اقتراحات تنتظر مراجعتك — لم يُنفَّذ بعد. المساعد الحالي يقترح ردودًا ومسودات عروض موسومة وضع تجريبي داخل صندوق الوارد فقط، ولا يرسل شيئًا ولا ينشئ أوردرًا.',
    teamTitle: 'فريق العمل', teamDesc: 'المالك يقدر يضيف أعضاء بأقسام محددة بس.', doInvite: 'إضافة العضو',
    pmcfgTitle:'طرق الدفع المتاحة لعملائك',pmcfgDesc:'اختار الطرق اللي متجرك بيقبلها فعلاً. ده مش إثبات دفع ولا ربط بمزود دفع. من غير إعداد محفوظ تفضل المحاكاة القديمة غير متحققة من سياسة متجرك.',pmcfgSave:'حفظ طرق الدفع',pmcfgConfigured:'الطرق محفوظة بتأكيد مالك المتجر. الدفع نفسه لسه يحتاج تحقق منفصل.',pmcfgUnknown:'سياسة طرق الدفع مش متسجلة. مفيش طريقة متحققة من متجرك لحد ما تحفظ اختيارك.',
    piTitle: 'بيانات استقبال التحويل',
    piDesc: 'يشاركها الوكيل مع العميل عند اختيار تحويل يدوي. الدفع يُعلَّم «مدفوعًا» منك فقط بعد مراجعة حسابك البنكي — لا من رسالة العميل.',
    piVf: 'رقم فودافون كاش', piIp: 'عنوان إنستاباي', piCash: 'ملاحظة للدفع عند الاستلام (اختياري)', piSave: 'حفظ البيانات',
    acTitle: 'التأكيد التلقائي للأوردرات',
    acDesc: 'بعد موافقة العميل على ملخص بشروطه الدقيقة في المحادثة، يتأكد الأوردر تلقائيًا بدل ما ينتظرك — بس لأوردرات القناة، وبدفع عند الاستلام أو تحويل وثّقته أنت بنفسك، وضمن السقوف دي. أي شرط يقع يرجع الأوردر لتأكيدك اليدوي.',
    acEnabled: 'تفعيل التأكيد التلقائي', acMax: 'أقصى إجمالي للأوردر (جنيه)', acCap: 'أقصى عدد تأكيدات تلقائية في الساعة', acSave: 'حفظ السياسة',
    accountTitle: 'الحساب', logout: 'خروج', pointsUnit: 'نقطة',
    pointsNote: '1 نقطة = 1 جنيه مصري · صلاحية الشحنات حسب إعداد المنصة (قيمة تجريبية قابلة للتغيير) · الأقدم بيتخصم الأول',
    topupTitle: 'طلب شحن', top500: '500 نقطة بـ500 جنيه', top1000: '1000 نقطة بـ1000 جنيه', top2000: '2000 نقطة بـ2000 جنيه', top5000: '5000 نقطة بـ5000 جنيه',
    doTopup: 'إرسال طلب الشحن للمراجعة', topHist: 'طلبات الشحن السابقة',
    errGeneric: 'حصل خطأ', amountEGP: '{n}ج', ptsUnit: 'نقطة',
    stPending: 'قيد المراجعة', stApproved: 'مقبول', stRejected: 'مرفوض',
    infRunBtn: 'تشغيل الاستدلال (0.15 نقطة)', infTitle: 'مسودات الاستدلال المنظم',
    infActReply: 'رد مقترح', infActQuote: 'مسودة عرض سعر', infActBooking: 'عرض حجز', infActEscalate: 'تصعيد لك',
    infQuoteLine: '{qty} × «{title}» بسعر {price} من قاعدة البيانات', infBookingLine: 'خدمة: «{title}» — الخانات من محرك الحجز عند التحقيق',
    infGuard: 'رفضه حارس النصوص — سُجل تصعيدًا بلا نص', infEscalated: 'صعّده المزود — بلا مسودة',
    infUndeliverable: 'أُهملت: سُوّيت العملية بالاسترداد أثناء التوليد — لا مسودة', infDraftOnly: 'مسودة داخلية — لا تُرسل',
    infDoneMock: 'مسودة استدلال جاهزة (محاكاة موسومة — ليست مخرجات نموذج حقيقي)', infDone: 'مسودة استدلال جاهزة', infReplayed: 'نفس الرسالة — أُعيدت النتيجة بلا خصم مضاعف',
    infToOrderBtn: 'استخدام في أوردر جديد', infToBookingBtn: 'استخدام في حجز جديد',
    infPrefilledOrder: 'عُبّئ النموذج من المسودة — أكمل البيانات واحسب الملخص (السعر والشحن من الخادم)',
    infPrefilledBooking: 'عُبّئ النموذج من المسودة — اختر الخانة من المتاح الآن وسجّل الحجز',
    infProductGone: 'المنتج/الخدمة لم تعد متاحة — المسودة لا تُتحقق',
    usageTitle: 'كشف الاستخدام', usageNote: 'خصومات نقاط متجرك حسب الإجراء واليوم، ودفعات الرصيد وحالتها — من دفاتر المنصة مباشرة.',
    topupMore:'تحميل طلبات شحن أقدم',topupReload:'إعادة تحميل الأحدث',topupLoaded:'المحمّل {n} طلب شحن حسب الإنشاء. الحالة حسب وقت القراءة، والجديد بعد إعادة التحميل. ليست إثبات تحويل مالي.',planMore:'تحميل خطط أقدم',planReload:'إعادة تحميل الأحدث',planLoaded:'المحمّل {n} خطة حسب الإنشاء، حالتها حسب وقت القراءة. الجديد بعد إعادة التحميل. جدولة محلية وليست نشرًا.',accountPasswordTitle:'تغيير كلمة سر الحساب',accountPasswordNote:'يغيّر كلمة سر حسابك في كل المتاجر. عند النجاح تنتهي كل الجلسات السابقة، وتبقى جلستك الجديدة فقط.',accountPasswordCurrent:'كلمة السر الحالية',accountPasswordNew:'كلمة السر الجديدة (8 أحرف على الأقل)',accountPasswordConfirm:'تأكيد كلمة السر الجديدة',accountPasswordSave:'تغيير كلمة السر',accountPasswordInvalid:'أدخل كلمة السر الحالية وجديدة من 8 أحرف على الأقل.',accountPasswordMismatch:'تأكيد كلمة السر الجديدة غير مطابق.',accountPasswordWorking:'جارٍ تغيير كلمة السر، لا تكرر الطلب.',accountPasswordWrong:'كلمة السر الحالية غير صحيحة. لم تتغير كلمة السر.',accountPasswordFailed:'لم يتم تغيير كلمة السر. أعد تسجيل الدخول للتحقق قبل المحاولة.',accountPasswordUnknown:'النتيجة غير متحققة. لا تكرر الطلب، سجّل الدخول للتحقق باستخدام الجديدة أو الحالية.',accountPasswordDone:'تم تغيير كلمة السر وإنهاء الجلسات السابقة. أنت في جلسة جديدة.',usageFrom:'من يوم (UTC)',usageTo:'إلى يوم (UTC)',usageApply:'عرض الفترة',usageReset:'آخر 30 يومًا',usageInvalid:'اختر تاريخ بداية ونهاية صالحين، والنهاية بعد البداية أو نفس اليوم.',usageDateNote:'أيام UTC كاملة، تاريخ النهاية مشمول. دفعات الرصيد وحالتها الحالية لا تتغير باختيار الفترة.',usageWindow: 'من {from} (مشمول) إلى {to} (غير مشمول)، UTC', usageTotal: 'إجمالي الخصومات: {n} نقطة',
    usageByAction: 'الخصومات حسب الإجراء', usageByDay: 'الخصومات حسب اليوم', usageBatches: 'دفعات الرصيد',
    usageColAction: 'الإجراء', usageColCount: 'العدد', usageColPoints: 'النقاط', usageColDay: 'اليوم',
    usageColKind: 'النوع', usageColRemaining: 'المتبقي', usageColExpiry: 'الانتهاء',
    usageNoExpiry: 'بدون انتهاء', usageEmpty: 'لا خصومات في الفترة دي', usageNoBatches: 'لا دفعات',
    helpBookingTitle:'شرح حجز خدمة محلي من البداية',helpBookingNote:'ثماني لقطات بعد خطوات فعلية ببيانات توضيحية: إضافة خدمة، منطقة زمنية، توافر، خانة، تسجيل، تأكيد محلي وإعادة تحميل. صامت بعناوين عربية، ليس تسجيلًا متصلًا أو فيديو يوتيوب. إدخال التاجر وتأكيده لا يثبتان موافقة مستقلة من العميل ولا دفعًا أو تقويمًا خارجيًا.',helpBookingTranscript:'أضف الخدمة بسعرها ومدتها. في الحجوزات اختر الخدمة وأكد المنطقة الزمنية ثم أضف نافذة التوافر. اختر خانة من أزرار المواعيد المجمعة حسب اليوم وأدخل بيانات العميل. التسجيل يبدأ بانتظار التأكيد. راجع السجل ثم أكد محليًا فقط بعد الاتفاق مع العميل. أعد التحميل وتحقق من بقاء السجل. لا رسالة أو دفع أو تقويم خارجي.',
    helpVideoTitle: 'شرح مصور: إضافة منتج وتعديل قيمه',helpVideoNote:'شرح محلي صامت بخطوات عربية وبيانات توضيحية. ليس فيديو يوتيوب ولا تنفيذًا على متجر حقيقي.',helpVideoTranscript:'اختر منتجًا سلعيًا. أدخل الاسم والسعر والمخزون وراجعها ثم أضف المنتج. من الكتالوج اختر تعديل الاسم والسعر والمخزون، راجع القيم واحفظها. التحديث محلي ولا يغير أسعار الطلبات السابقة.',
    helpTopics: [
  {
    "t": "البداية وتهيئة المتجر",
    "body": "ابدأ من «تهيئة متجرك». التقدم إرشادي فقط، ولا يثبت جاهزية الربط أو الدفع الحقيقي. الأعضاء يحتاجون صلاحية القسم، وإدارة الفريق للمالك.",
    "steps": [
      "راجع الخطوات السبع. إضافة منتج وحد تنبيه تُحتسب من البيانات الفعلية، أما خطوات المراجعة فتؤشرها بعد تنفيذها.",
      "من «الإعدادات» احفظ بيانات استقبال التحويل الصحيحة. لا تضع كلمات مرور أو مفاتيح في التعليمات.",
      "من «المساعد» احفظ تعليمات نبيه. للخدمات أضف خدمة ثم من «الحجوزات» أكد المنطقة الزمنية واضبط المتاح.",
      "لإضافة موظف: سجّله أولًا، ثم من «الإعدادات» أضف إيميله والأقسام المطلوبة فقط. يختار المتجر من قائمة المتاجر بعد الدخول."
    ]
  },
  {
    "t": "الأوردرات والدفع",
    "body": "الأوردر المحلي وتأكيد الدفع عمليتان مختلفتان. ملخص الطلب لا يعني أن العميل وافق، ورسالة التحويل ليست إثبات استلام.",
    "steps": [
      "في «الأوردرات» اختر السلعة والكمية والمحافظة وأدخل اسم العميل وهاتفه وعنوانه وطريقة الدفع. اضغط «احسب الملخص».",
      "راجع السعر والشحن والإجمالي مع العميل قبل التأكيد. النموذج اليدوي يسجله التاجر؛ لا تعتبر ضغطتك موافقة مستقلة من العميل.",
      "في مسار القناة، موافقة العميل مرتبطة بهويته وبنفس الشروط المعروضة. أي تغيير يستلزم عرض الشروط الحالية وموافقة جديدة.",
      "بعد التأكيد راجع الأوردر والمخزون. في التحويل اليدوي راجع حسابك أنت قبل تعليم «مدفوع». لا يوجد دفع إلكتروني أو شراء من متجر خارجي هنا."
    ]
  },
  {
    "t": "المنتجات والمخزون",
    "body": "الكتالوج يدعم السلع والخدمات. المخزون داخلي للتاجر؛ الرد للعميل يعرض التوفر فقط.",
    "steps": [
      "من «المنتجات» اختر «منتج سلعي»، وأدخل الاسم والسعر والمخزون. أو اختر «خدمة بمواعيد» وأدخل المدة من 5 إلى 480 دقيقة.",
      "للسلعة حدد حد تنبيه المخزون. راجع الجرس وبطاقة «محتاجينك دلوقتي» عند وصول المخزون للحد.",
      "للتعديل راجع القيم الحالية ثم احفظ القيم المعروضة. عند تعارض تحديث أعد تحميل القيم بدل الكتابة فوق تغيير أحدث. أسعار الطلبات السابقة لا تتغير.",
      "CSV للسلع النشطة بالجنيه فقط، حتى 200 صف. المعاينة لا تضيف شيئًا؛ راجع ثم أكد. الخدمات تُضاف بالنموذج ولا تدخل التصدير.",
      "للخدمة افتح «الحجوزات»: اختر الخدمة أولًا، وأكد المنطقة الزمنية إذا طُلبت، ثم اضبط المتاح للخدمة. اختر خانة من أزرار المواعيد المجمعة حسب اليوم وأدخل العميل. استيراد ICS تجريبي وليس اتصال تقويم حي."
    ]
  },
  {
    "t": "الرسايل والقنوات",
    "body": "قناة المحاكاة المحلية تختلف عن ويبهوك الوارد. لا يوجد ربط اجتماعي جاهز أو إرسال فعلي للعميل.",
    "steps": [
      "من «قنوات ويبهوك واردة وقنوات محاكاة محلية» اختر قناة محاكاة محلية للاختبار فقط ثم أنشئها. لا تحتاج مفتاحًا ولا تستقبل من الخارج.",
      "من «صندوق الوارد» أضف رسالة تجريبية واختر القناة المحلية. راجع الوسم قبل تجربة مساعد البيع أو الحجز.",
      "الويبهوك العام مسار تقني منفصل: مفتاحه يظهر مرة واحدة. احفظه بأمان خارج المحادثات والفيديو ولا تشاركه مع العملاء. المفتاح لا يثبت موافقة العميل.",
      "أي حالة تجهيز أو حجز كلفة محلية ليست رسالة مرسلة. الربط الحقيقي يحتاج تنفيذًا واعتماد أصول وصلاحيات، وليس مجرد إدخال كلمة مرور."
    ]
  },
  {
    "t": "مساعد البيع والمساعد",
    "body": "نبيه يعمل حاليًا بقوالب محلية موسومة «وضع تجريبي»، وليس نموذج ذكاء اصطناعي حقيقيًا. التعليمات لا تمنح صلاحية دفع أو إرسال.",
    "steps": [
      "في «المساعد» راجع افتراضي المنصة وحدود الأمان وأضف تعليمات متجرك ثم احفظها.",
      "من المحادثة راجع رسالة العميل والمنتج قبل طلب اقتراح أو مسودة استدلال. راجع تكلفة النقاط المعروضة؛ تكرار أفعال مختلفة قد يستهلك نقاطًا تجريبية.",
      "مسودة عرض أو استدلال ليست أوردرًا. إغلاق البيع التجريبي متاح لقناة محاكاة موسومة فقط ويحتاج بيانات العميل وعرض الشروط وموافقته.",
      "للخدمات استخدم مساعد الحجز مع خانة متاحة وموافقة على نفس الشروط. لا تعتبر إنشاء حجز محلي تأكيد موعد على تقويم خارجي."
    ]
  },
  {
    "t": "المحتوى والنشر",
    "body": "توليد المحتوى والنشر الحاليان تجربة محلية. لا يوجد نشر على فيسبوك أو إنستجرام أو تيك توك من هذه الواجهة.",
    "steps": [
      "من «المحتوى» اختر أسبوعًا يبدأ يوم السبت وولّد الخطة بعد مراجعة تكلفة النقاط المعروضة.",
      "افتح الخطة وراجع النصوص واعتمد المناسب. اعتماد النص لا ينشره خارجيًا.",
      "لمحاكاة النشر فقط حدد نافذة زمنية وسقفًا يوميًا واحفظ التفويض، ثم أدخل الخطة وشغّل «محاكاة المستحق الآن».",
      "راجع حالات الطابور. تغيير التفويض يبطل الطابور القديم. محولات وعمال الاختبار المحلية ليست نشرًا خلفيًا متصلًا. التعليقات كذلك مسودات محلية بمراجعة بشرية."
    ]
  },
  {
    "t": "الرصيد والشحن",
    "body": "نقاط المنصة منفصلة عن أموال عملائك. الأرصدة والطلبات هنا محلية تجريبية، وليست إثبات تحويل أو تحصيل حقيقي.",
    "steps": [
      "افتح «الحساب» وراجع رصيد نقاط المتجر وكشف الاستخدام حسب الإجراء واليوم ودفعات الرصيد.",
      "قبل طلب شحن راجع الباقة وملاحظة التحويل. الطلب يذهب لمراجعة مشغّل المنصة ولا يضيف رصيدًا لمجرد إرساله.",
      "لا ترسل أموالًا حقيقية اعتمادًا على هذه التجربة. لا تدخل أرقام بطاقات أو كلمات مرور في ملاحظة التحويل.",
      "راجع حالة الطلب والدفعات بعد قرار المشغّل. تعليم أوردر عميل «مدفوع» لا يشحن نقاط المنصة والعكس صحيح."
    ]
  }
],
    custShown: 'يعرض {shown} من {total}', custMore: 'عرض المزيد', custTruncNote: 'القائمة مقتطعة بحد واضح — أكمل بزر «عرض المزيد»', custIncludesDrafts: 'يشمل المسودات والملغاة', custPaidVerified: 'مدفوع موثّق', custCanceled: '{n} ملغاة', custSnapshot: 'لقطة وقت أول تحميل — أعد فتح القسم لرؤية أحدث نشاط',
    vCustomers: 'العملاء', custNote: 'سجل مجمّع من الأوردرات المسجلة برقم الهاتف كما هو — ليس تأكيد هوية ولا دمج حسابات.', custOrders: 'الأوردرات: {n}', custTotal: 'إجمالي مسجل', custLastOrder: 'آخر أوردر', custNone: 'لا عملاء بعد — يظهرون هنا من الأوردرات المسجلة',
    authTempPass: 'حسابك مُوفَّر بكلمة مؤقتة — غيّرها الآن للمتابعة', authNoTenant: 'مفيش نشاط مرتبط بالحساب ده', authPassChanged: 'تم تغيير كلمة السر — جاري الدخول', vBilling: 'الفواتير',
    qcCollected: 'مقترح من المحادثة (قارئ حتمي وضع تجريبي — غير مؤكد): ', qcPayClaim: 'العميل يقول إنه دفع — ادعاء غير موثّق؛ تحقق يدويًا قبل أي اعتماد مالي', qcPmVodafone: 'فودافون كاش', qcPmInstapay: 'إنستاباي', qcPmCod: 'كاش عند الاستلام', qcPmOther: 'أخرى',
    reviewMessages:'رسائل العميل للمراجعة',reviewMessagesAck:'راجعت الرسائل وكل البيانات. الحقول الحالية هي الملخص الصحيح لعرضه من جديد، والحفظ ليس موافقة من العميل.',
    reviseSummary:'تعديل الملخص القائم',revisionConsent:'راجع بيانات الملخص القائم وحدّثها. الحفظ يبطل الموافقة السابقة عند تغيّر الشروط. ارجع للمحادثة لعرض الشروط الجديدة وطلب موافقة جديدة، لا يتم تأكيد الطلب هنا.',
    clDetailsReview:'فيه رسائل بعد الملخص محتاجة مراجعة. راجعها وحدّث أو احتفظ بالبيانات، وبعدها اعرض الشروط واطلب موافقة جديدة.',
    clCreated: 'محوّل المحاكاة وجّه تأكيد العميل — أُنشئ أوردر ملخص عبر بوابات القناة: {total}', clConfirmed: 'محوّل المحاكاة وجّه موافقة العميل على الشروط المعروضة', clPayClaim: 'ادعاء دفع من العميل — لا تأكيد آلي؛ تحقق يدويًا أولًا', clFailed: 'تعذر توجيه التأكيد عبر بوابات القناة — راجع التفاصيل', clAwaiting: 'الحقول اكتملت — بانتظار تأكيد العميل الصريح', clAwaitingTerms: 'بانتظار موافقة العميل على ملخص الشروط المعروض', clClosed: 'هذه المسودة أُغلقت بالفعل', clNotSim: 'الإغلاق الآلي المحاكى متاح على قنوات المحاكاة الموسومة فقط — هذه قناة غير موسومة محاكاة', clRepresented: 'تغيّرت الشروط بعد عرضها — أعاد محوّل المحاكاة عرض الشروط الحالية؛ بانتظار موافقة جديدة', clbCreated: 'محوّل المحاكاة وجّه موافقة العميل على الخانة المعروضة — أُنشئ حجز (بانتظار تأكيدك من الحجوزات)', clbBooked: 'الحجز قائم بالفعل لهذا العرض — لا حجز مكرر', clbAwaiting: 'العميل اختار خانة وسُجّل عرضها — بانتظار تأكيده الصريح عليها', clbPhone: 'بانتظار رقم تليفون العميل قبل ملخص تأكيد الحجز', clbSlot: 'بانتظار اختيار العميل خانة بعينها من المعروض ثم تأكيده', clbChanged: 'اتجدد عرض الخانات بعد آخر عرض مسجل — بانتظار اختيار جديد من العرض الحالي', clbTerms: 'تغيّرت شروط الخدمة بعد العرض — أُعيد عرضها بالشروط الحالية؛ بانتظار موافقة جديدة من العميل', clbDeclined: 'العميل رفض/ألغى العرض المعلق — سُجّل القرار؛ أي حجز لاحق يتطلب اختيارًا وموافقة جديدتين', clbDetails: 'اتغيرت تفاصيل العرض (رقم الهاتف) بعد العرض — أُعيد عرض الملخص بالرقم الأحدث؛ بانتظار موافقة جديدة من العميل', chSimLane: 'باب محلي: رسائلها التركيبية من صندوق الوارد — لا نقطة خارجية', chSim: 'محاكاة محلية', chSimLabel: 'قناة محاكاة محلية موسومة — لإغلاق البيع التجريبي فقط، ليست قناة حقيقية', chSimNoSecret: 'قناة محاكاة محلية: لا مفتاح لها ولا تستقبل من الخارج — رسائلها التركيبية تُدخل محليًا موسومة من صندوق الوارد.',
    capMockNote: ' — (نص تجريبي وضع تجريبي، ليس نموذجًا حقيقيًا)', capLiveNote: ' — (مزود ذكاء اصطناعي مهيأ)', capBalSuffix: ' · الرصيد: ',
    payMarkedPaid: 'اتعلّم مدفوع بعد مراجعتك لحسابك', payMarkedRejected: 'اتعلّم مرفوض الدفع', payStaleSuffix: ' — أعد حساب الملخص قبل التأكيد',
    odLoading: 'جارٍ التحقق من تفاصيل الأوردر…', odFetchErr: 'تعذر التحقق من تفاصيل الأوردر. أعد المحاولة قبل الاعتماد على أي رقم أو حالة.',
    npStoredConfirmed:'تم التحقق من حفظ تعليمات مخصصة. النص الحالي قد يتضمن تعديلات أحدث غير محفوظة.',npSaving:'جارٍ حفظ النص الحالي...',npSaveUnknown:'لم نتحقق من نتيجة الحفظ. احتفظ بنصك وأعد تحميل التعليمات للمراجعة قبل المحاولة.',npSavedNewerDraft:'اتحفظ النص السابق. التعديلات الأحدث هنا لم تُحفظ بعد.',npForbidden: 'قسم الإعدادات غير ممنوح لك — اطلبه من مالك المتجر', npLoadErr: 'تعذّر تحميل التعليمات', npDefault: 'تستخدم حاليًا افتراضي المنصة فقط — أضف تخصيصك وسيُضاف فوقه', npLastSave: 'آخر حفظ {ts}', npPlatformDefault: '(الافتراضي البرمجي — لم يخصّصه مالك المنصة بعد)\n\n', npSaved: 'حُفظت التعليمات — تسري على المساعد من الآن',
    rcH: 'تعارضات التقويم الخارجي', rcSim: '(استيراد محلي تجريبي — لا تقويم حقيقي متصل)', rcD: 'حدث مستورد متداخل لا يلغي الحجز تلقائيًا. إعادة الجدولة اختيار منك محليًا، ليست موافقة جديدة من العميل ولا إشعارًا له. راجع الخانة ثم احسم البند.', rcSrcLabel: 'اسم المصدر', rcSrcAdd: 'أضف مصدرًا', rcSrcEmpty: 'لا مصادر — أضف مصدرًا ثم استورد نص ICS تجريبيًا.', rcSrcNone: 'لا مصادر', rcSrcRequired: 'أضف مصدرًا أولًا', rcPickSrc: 'المصدر', rcIcs: 'نص ICS تجريبي (أوقات UTC بصيغة Z فقط). كل استيراد لقطة كاملة للمصدر: تغيّر التوقيت يحرّر القديم ويحجب الجديد، والحذف/الإلغاء يزيل الحجب. الإغلاق الآلي لا يحسم شيئًا: التعارض يعود للظهور. ما تحسمه أنت يبقى محسومًا لنفس فترة الحدث والحجز فقط، وأي تغيير فيهما يفتح بندًا جديدًا', rcImportBtn: 'استورد', rcImported: 'جديد {i}، محدَّث {u}، بلا تغيير {x}، مُزال {r}، تعارضات فُتحت {c} وأُغلقت {cl}', rcKindFixture: 'استيراد محلي تجريبي', rcItemsEmpty: 'لا تعارضات مفتوحة لهذه الخدمة.', rcBookingAt: 'الحجز', rcBusyAt: 'الحدث الخارجي', rcDismiss: 'إغلاق بملاحظة', rcCancelB: 'إلغاء الحجز', rcRebook: 'إعادة جدولة', rcNotePh: 'ملاحظة/سبب…', rcSlotRequired: 'اختر الخانة الجديدة', rcDone: 'تم الحسم',
    catalogAmbiguous: 'الاسم يطابق أكتر من منتج أو خدمة. التاجر يحدد اسم مميز قبل أي طلب أو حجز. لم نختَر منتجًا تلقائيًا (وضع تجريبي).',
    convSuggBtn: 'اقترح ردًا (وضع تجريبي)', convSalesBtn: 'مساعد البيع (وضع تجريبي)', convBookingBtn: 'مساعد الحجز (وضع تجريبي)', convActionsNote: 'محاكاة محلية (وضع تجريبي)، لا إرسال خارجي. اقتراح الرد مسودة للمراجعة. مساعد البيع والحجز قد ينشئان سجلًا تجريبيًا بعد الموافقات المطلوبة. الاستدلال: 0.15 نقطة بسعر مرجعي مخطط.', boOffer: 'عرض خانات', boSlots: 'الخانات المعروضة (لقطة وقت الإنشاء — المتبقّي أعدادها لحظتها، لا حجز سعة)', boFooter: 'لقطة خانات للعرض فقط — ليست حجزًا ولا حجز سعة؛ الحجز يمر ببواباته المستقلة ويُعاد حساب الخانة لحظتها · {ts}', boBookingLinked: 'تحوّل إلى حجز {id} — الحالة: {status}', baReady: 'جهّزت عرض الخانات — راجعه بالأسفل (ليس حجزًا)', baNoOffer: 'لا عرض: لا خدمة مطابقة أو لا خانات متاحة (أو المنطقة الزمنية غير مؤكدة)',
    qpPrepareBtn: 'جهّز رد المتسوق (محاكاة محلية)', qpPrepared: 'تم تجهيز الظرف المحلي — راجع حالة العملية بالأسفل (لا إرسال فعلي)', qpDuplicate: 'العملية مجهزة مسبقًا لهذه المسودة', qpOrderLinked: 'تحوّلت إلى أوردر {id} — الحالة: {status}', lsOrderLinked: 'المسودة تحوّلت إلى أوردر {id} — {status}',
    qfGov: 'المحافظة', qfPhone: 'رقم الهاتف', qfAddress: 'تفاصيل العنوان', qfName: 'اسم العميل', qfPayment: 'طريقة الدفع', qfQty: 'الكمية', qfCity: 'المدينة',
    qstOpen: 'مفتوحة', qstSuperseded: 'أُزيحت بأحدث', qstCancelled: 'ملغاة',
    qdDraft: 'مسودة عرض', tagMock: '(mock)', qdShip: ' + شحن {amount}', qdTotal: ' = <b>{amount}</b>', qdMissing: 'حقول ناقصة (كشف استدلالي، ليس تحققًا): {fields}', listSep: '، ', qdFooter: 'مسودة للعرض فقط — ليست أوردرًا ولا خصم مخزون ولا تثبيت سعر؛ الأوردر يمر ببواباته المستقلة · {ts}',
    lsLoading: 'جارٍ التحقق من التحضير المحلي…', lsForbidden: 'حالة التحضير المحلي متاحة لمالك المتجر فقط.', lsInvalid: 'تعذر التحقق من حالة التحضير. لا تعتبره إرسالًا أو تسليمًا.', lsTitle: 'حالة الرد المحضّر (اختبار محلي فقط)', lsSub: 'لا قناة إرسال حية موصولة. هذه الحالات لا تثبت وصول رسالة للعميل أو حجز أموال فعلية.',
    lsStPrepared: 'رد محضّر محليًا، لم يُرسل', lsStLeased: 'محجوز لاختبار محلي، ليس إرسالًا', lsStUnknown: 'نتيجة غير معروفة، ممنوع تكرار الإرسال تلقائيًا', lsStAccepted: 'قبول تجريبي محلي فقط، ليس تسليمًا', lsStRejected: 'رفض تجريبي محلي', lsStCancelled: 'أُلغي التحضير المحلي', lsStDelivered: 'حالة محلية غير موثقة للتسليم', lsStRead: 'حالة محلية غير موثقة للقراءة', lsStFallback: 'حالة غير معروفة، تحتاج مراجعة',
    lsWRevoked: 'التفويض المحلي مسحوب', lsWStopped: 'متوقف بسبب حد التكلفة أو تعارض', lsWExpired: 'نافذة التفويض انتهت', lsWChanged: 'تغيّرت نسخة التفويض', lsWCatalog: 'تغيّر السعر أو المنتج أو المخزون، يلزم فحص جديد', lsWNewer: 'توجد رسالة أحدث، الرد المحفوظ قديم', lsWReview: 'مراجعة مطلوبة، لا توجد مصالحة تلقائية', lsWUncertain: 'التكلفة غير محسومة، الحجز المحلي لا يُحرر تلقائيًا',
    lsCostHeld: 'حجز تكلفة محلي محفوظ', lsCostSettled: 'تسوية اختبارية فقط', lsCostReleased: 'حجز اختباري مُحرر، ليس استردادًا فعليًا', lsCostFallback: 'التكلفة غير متحققة', lsLocalOnly: 'محلي فقط · لا يوجد إذن إرسال', lsEmpty: 'لا رد محضّر لهذه المحادثة. مسودة العرض وحدها لا تعني تحضير رسالة أو إرسالها.',
    saReady: 'اتجهزت مسودة عرض موسومة وضع تجريبي — للعرض فقط ولا تُنشئ أوردرًا', saNoIntent: 'لا نية منتج واضحة في الرسالة الأخيرة',
    plPickWeek: 'اختر بداية الأسبوع (يوم سبت)', plDup: 'الخطة موجودة بنفس المفتاح', plCreated: 'اتولدت الخطة (وضع تجريبي موسوم)', plWeekRow: 'أسبوع {week}', plNoPlans: 'لا خطط بعد',
    plStDraft: 'مسودة', plStApproved: 'معتمدة', plStScheduled: 'مجدولة (محلي)',
    dSat: 'السبت', dSun: 'الأحد', dMon: 'الاثنين', dTue: 'الثلاثاء', dWed: 'الأربعاء', dThu: 'الخميس', dFri: 'الجمعة',
    piStPending: 'معلق', piStApproved: 'معتمد', piStRejected: 'مرفوض', piStScheduled: 'مجدول (محلي)', piLocalTime: 'موعد محلي: {ts}', piApproveBtn: 'اعتماد هذا النص', plApproveScheduleBtn: 'اعتماد الخطة وجدولتها محليًا (لا نشر فعلي)', plScheduledMsg: 'اتجدولت محليًا — موسومة، لا نشر خارجي',
    mpLoadErr: 'تعذر تحميل محاكي النشر', mpPolicyOn: 'تفويض المحاكاة مفعّل، النسخة {gen}. لا نشر حي.', mpPolicyOff: 'تفويض المحاكاة متوقف، النسخة {gen}. لا نشر حي.', mpNoPolicy: 'لم يُضبط تفويض محاكاة بعد. النشر الحي غير موصول.',
    mpStQueued: 'في الطابور المحلي', mpStSimulated: 'تمت محاكاته فقط', mpStSkipped: 'لم يُنفذ',
    mpRDisabled: 'التفويض متوقف', mpRPolicyChanged: 'تغيّرت نسخة التفويض', mpROutsideWindow: 'خارج نافذة التفويض', mpRContentChanged: 'تغيّر النص أو رُفض العنصر', mpRDailyCap: 'اكتمل السقف اليومي', mpRAlreadySim: 'حُوكيت هذه النسخة سابقًا', mpRLocalMock: 'محاكاة محلية فقط', mpRUnknown: 'سبب غير معروف، يحتاج مراجعة', mpRPending: 'لم يحِن التنفيذ المحلي بعد',
    mpConnErr: 'تعذر الاتصال. لم نتمكن من التحقق من التفويض.', mpRunMsg: 'محاكاة فقط: {processed} منفذ محليًا، {skipped} متروك. لا إرسال خارجي.', mpEnqueueMsg: '{queued} عناصر أُضيفت للطابور المحلي، دون إرسال.', mpPolicySaved: 'حُفظ تفويض المحاكاة فقط.', mpOpErr: 'تعذرت العملية', mpConnErr2: 'انقطع الاتصال. النتيجة غير متحققة، أعد تحميل الحالة قبل المحاولة.', mpBadDates: 'أدخل بداية ونهاية صحيحتين',
    chRevoke: 'إيقاف', chNone: 'لا قنوات بعد', chCreated: 'القناة اتعملت. المفتاح يظهر مرة واحدة فقط — انسخه الآن.', chSimCreated: 'قناة المحاكاة اتعملت — لا مفتاح لها؛ أدخل الرسائل التركيبية محليًا من صندوق الوارد.', chSecretBox: 'المفتاح السري (لن يظهر مرة أخرى):', chSecretHow: 'أرسله في ترويسة {hdr} مع كل طلب POST لـ {endpoint} بجسم JSON فيه customerName وbody وeventId (معرّف فريد للحدث يمنع التكرار).', chRevoked: 'القناة اتوقفت فورًا — مفتاحها لم يعد يعمل',
    inboxSuggMock: 'اقتراح (وضع تجريبي، لا يُرسل)', inMsgSuggMock: 'الاقتراح وضع تجريبي موسوم — مرجع للتاجر فقط ولا يُرسل', orderTitleUnrecorded: 'اسم المنتج وقت الطلب غير مسجل', odTitle: 'تفاصيل الأوردر', odProduct: 'المنتج', odUnitQty: 'سعر الوحدة × الكمية', odShipping: 'الشحن ({gov})', odTotalRecorded: 'الإجمالي المسجل', odCustomer: 'العميل', odAddress: 'العنوان', odNoAddress: 'بلا عنوان تفصيلي مسجل', odNotes: 'ملاحظات', odConsent: 'الموافقة على الشروط', odPayment: 'الدفع', odSource: 'المصدر',
    odConsentSummary: 'لم تُسجّل موافقة العميل على الشروط بعد — الأوردر ملخص بانتظار الموافقة ثم تأكيدك', odConsentAt: 'سُجّلت موافقة العميل على الشروط في {dt} — بانتظار تأكيدك أنت', odConsentNoDt: 'سُجّلت موافقة العميل على الشروط — بانتظار تأكيدك أنت', odConsentCanceledAt: 'الأوردر ملغي · كانت موافقة العميل مسجلة في {dt}', odConsentCanceledNo: 'الأوردر ملغي · بلا موافقة عميل مسجلة', odConsentRecorded: 'سُجّلت موافقة العميل على الشروط في {dt}', odConsentMissing: 'بلا موافقة عميل مسجلة — أُكّد من لوحة التاجر',
    odProvChannel: 'وصل عبر قناة واردة', odProvManual: 'أُنشئ يدويًا من لوحة التاجر', odProvConv: 'مرتبط بمحادثة واردة', odProvQuote: 'مبني على مسودة عرض سعر موسومة', odProvHandle: 'مقبض المتسوق: {h}',
    odPayRef: 'مرجع التحويل الذي أرسله العميل: {ref} — ادعاء يُراجَع في حسابك قبل التعليم كمدفوع', odPayVerifiedAt: 'سجّلت وصول المبلغ في {dt}', odOverride: '⚠ أُكّد بلا تحصيل مؤكد في {dt} — قرار موثّق بالشحن قبل إثبات الدفع',
    odMetaCreated: 'أُنشئ في {dt}', odMetaSummary: ' · آخر ملخص {dt}', odMetaStatus: ' · الحالة: {s}', odMetaId: 'معرّف الأوردر: {id}', odMetaTerms: ' · بصمة الشروط: {fp}… (للمطابقة الفنية، ليست إثبات دفع)', odLocalNote: 'بيانات محلية مسجلة فقط — تأكيد استلام المبلغ والتسليم الفعلي مسؤوليتك خارج المنصة حاليًا.',
    compactSource:'المصدر',compactStatus:'الحالة',compactActions:'الإجراءات',ostSummary: 'ملخص بانتظار التأكيد', ostCustomerConfirmed: 'العميل أكّد — بانتظار تأكيدك', ostConfirmed: 'مؤكد', ostShipped: 'مشحون', ostDelivered: 'مُسلّم', ostCanceled: 'ملغي',
    paysUnpaid: 'غير مدفوع', paysAwaiting: 'بانتظار تحققك من وصول التحويل', paysVerified: 'مدفوع', paysRejected: 'دفع مرفوض',
    noTopups: 'لا طلبات بعد', noProducts: 'لا منتجات بعد', noAlerts: 'لا تنبيهات — حدد حدًا لكل منتج من قائمة المنتجات',
    noOrders: 'لا أوردرات بعد', noOrdersOv: 'لا أوردرات بعد — أضف منتجًا ثم سجّل أول أوردر', noConvs: 'لا محادثات بعد',
    topDone: 'طلب الشحن اتسجل، وإدارة المنصة هتراجعه (ميعاد المراجعة غير محدد بعد)', memAdded: 'العضو اتضاف بنجاح', prodAdded: 'المنتج اتضاف', pKindGoods: 'منتج سلعي', pKindService: 'خدمة بمواعيد',
    prodServiceMeta:'{price}ج · خدمة {duration} دقيقة', lowStock: 'مخزون منخفض', prodMeta: '{price}ج · مخزون {stock}', thPh: 'حد التنبيه', saveTh: 'حفظ الحد', capMock: 'كابشن (تجريبي)',
    thCleared: 'أُلغي حد التنبيه', thNow: 'حد التنبيه الآن {n}',
    badgeNew: '{n} جديد', alertMeta: 'المتبقي {stock} (الحد {th})', readDone: 'مقروء', markRead: 'تمت القراءة',
    summaryUpdated: 'حدّثنا مسودتك القائمة — ', summaryReview: 'راجع الملخص ثم أكّد — الأسعار محسوبة على الخادم',
    payLineCod: 'الدفع: {m}', payLineTransfer: 'الدفع: {m} — يُسجَّل «بانتظار تحققك» ولا يُعلَّم مدفوعًا إلا منك بعد مراجعة حسابك',
    sumCustomer: 'العميل', sumPriceQty: 'السعر × الكمية', sumShipping: 'الشحن ({gov})', sumOther: 'أخرى',
    sumShippingVal: '{n}ج — قيمة مبدئية', sumTotal: 'الإجمالي',
    confirmBtn: 'تأكيد الأوردر وخصم المخزون', discardBtn: 'تجاهل المسودة',
    staleShort: 'تغيّرت بيانات الأوردر — أعد حساب الملخص قبل التأكيد', staleLong: 'تغيّرت بيانات الأوردر منذ عرض الملخص — أعد حساب الملخص قبل التأكيد',
    confirmAlready: 'الأوردر مؤكد من قبل (لا خصم مضاعف)', confirmDone: 'تم تأكيد الأوردر وخصم المخزون',
    confirmUnpaidBtn: 'تأكيد الشحن بلا تحصيل مؤكد (مسؤوليتك)',
    needsAddress: 'أدخل العنوان التفصيلي في النموذج ثم أكّد — ', draftClosedSuffix: ' — امسح النموذج وابدأ من جديد',
    orderCanceled: 'أُلغي الأوردر', orderCancelFail: 'تعذّر الإلغاء', newOrderReady: 'نموذج جاهز لأوردر جديد', draftDiscarded: 'أُلغيت المسودة',
    govChoose: 'اختر المحافظة…', govMissing: 'اختر المحافظة من القائمة أولًا — الشحن يُحسب عليها',
    membersOwnerOnly: 'إضافة الأعضاء وتعديل البيانات من حساب المالك فقط', settingsRO: 'تعذّر التحقق من الصلاحية — الإعدادات للعرض فقط الآن',
    piRO: 'عرض فقط — التعديل من حساب المالك', piAuditLine: 'آخر تعديل {date} — {n} تعديل مسجّل', piSaved: 'حُفظت البيانات',
    acLast: 'آخر تعديل {date}', acDefault: 'الافتراضي: معطّل — كل تأكيد يدوي حتى تفعّل السياسة',
    acLogH: 'آخر تأكيدات تلقائية:', acLogRow: 'أوردر {id} — {total}ج — {date}', acNums: 'أدخل أرقامًا صحيحة للسقوف', policySaved: 'حُفظت السياسة',
    custRef: 'مرجع العميل: {ref} (ادعاء يُراجع في حسابك)', paidArrived: 'وصل المبلغ', paidNotArrived: 'لم يصل',
    noAddr: 'بلا عنوان تفصيلي — يُستكمل قبل التأكيد', cancelOrderBtn: 'إلغاء الأوردر',
    overrideLine: '⚠ تأكيد بلا تحصيل مؤكد — سُجّل {date}', fullDetails: 'التفاصيل الكاملة',
    simArrived: 'وصلت رسالة محاكاة (موسومة — ليست من قناة حقيقية)',
    obStepsLbl: '{done}/{total} خطوات', obComplete: 'اكتملت التهيئة — كل الخطوات منجزة', obUnverified: 'التقدم غير متحقق',
    obConfirm: 'تأكيد', obUndo: 'التراجع عن التأكيد', obSettingsOnly: 'التأكيد لقسم الإعدادات', obGo: 'اذهب للقسم',
    obDerived: 'تتم بالفعل لا بالتأشير', obDonePill: 'تم', obLeftPill: 'متبقٍ',
    obLoadFail: 'تعذر تحميل التهيئة', obConfirmed: 'سُجل التأكيد', obUnconfirmed: 'أُلغي التأكيد',
    obDismissedMsg: 'أُخفيت اللافتة للجميع. تقدمك محفوظ، والعودة من «تهيئة المتجر» في القائمة',
    obkStoreProfile: 'راجع بيانات متجرك وتعليمات الدفع', obkFirstProduct: 'أضف أول منتج',
    obkStockAlert: 'اضبط حد تنبيه مخزون لمنتج واحد على الأقل', obkNabihPrompt: 'خصّص تعليمات نبيه لمتجرك',
    obkPaymentInstructions: 'سجّل بيانات استقبال التحويل (فودافون كاش/إنستاباي/كاش)',
    obkChannelLink: 'اربط قناة رسائل (ويبهوك تجريبي حتى تُعتمد القنوات الحية)',
    obkQuotesBoundary: 'أقرّ أن مسودات عروض نبيه ليست أوردرات ولا خصم مخزون ولا تثبيت سعر',
    ph: {assistantTrialPh:'اسأل عن منتج من متجرك',inboxSearchPh:'اسم العميل أو آخر رسالة', pass: 'كلمة السر', emailPh: 'الإيميل', oAddressPh: 'شارع/عمارة/دور', pTitlePh: 'اسم المنتج',pTitleEx:'مثال: تيشيرت قطن', pPricePh: 'السعر (جنيه)', pStockPh: 'المخزون', pDurationPh: 'مدة الخدمة (دقيقة)', mpPlanPh: 'اختر خطة من القائمة أدناه ثم استخدم معرّفها', chNamePh: 'اسم القناة (مثال: موقعي)', npPh: 'مثال: رد بلهجة ودية مختصرة، وذكّر العميل بسياسة الاستبدال خلال 14 يوم', memEmailPh: 'إيميل العضو (لازم يكون مسجل)', topNotePh: 'ملاحظة التحويل (رقم العملية / المحفظة)', suName: 'اسمك (اختياري)', suBiz: 'اسم النشاط التجاري', suPass: 'كلمة السر (8 حروف على الأقل)', cpCur: 'كلمة السر المؤقتة', cpNew: 'كلمة السر الجديدة (8 أحرف على الأقل)' },
  },
  en: {
    advancedSummary:'Advanced: custom instructions and safety limits',manualOrderSum:'+ Add an order yourself (from a phone call or WhatsApp)',ordersExplain:'All your orders in one place: the ones Nabih recorded from chats and the ones you add. The home page shows only the latest 5.',trialInstrLabel:'Test instructions (optional)',trialInstrPh:'You are a test assistant',trialToInbox:'Open conversations',inboxFilterHint:'Needs your reply = Nabih drafted a reply waiting for your approval. Open = all active chats. Closed = finished.',assistantTrialTitle:'Try Nabih replies locally',assistantTrialScope:'Test a customer message using your saved catalog and settings. A fixed template, not live AI. The conversation is not saved, no order is created and no points are charged. Do not enter real customer data.',assistantTrialLabel:'Test message',assistantTrialSend:'Try local reply',assistantTrialReset:'Start a new trial',
    inboxSearchLabel:'Search loaded conversations',inboxOpen:'Open',inboxResolved:'Closed locally',inboxDrafts:'Needs your reply',inboxAssistantSettings:'Nabih settings and prompts',inboxFilterScope:'Search and filters cover loaded pages only. Internal notes and closing a conversation do not reply to the customer.',inboxChoose:'Choose a conversation to view it.',inboxNoteLabel:'Internal team note, not a customer message',inboxSaveNote:'Save internal note',
    editServicePrice:'Edit service name, price and duration',editProduct:'Edit name, price and stock',saveProduct:'Save displayed values',cancelProductEdit:'Cancel edit',editProductNote:'Local catalog only. Review values before saving. Recorded order prices and booking intervals are unchanged. New slot offers use the new duration; no external store sync.',editValuesRequired:'Enter the required values before saving.',productUpdated:'Local product updated.',
    ciExport:'Export current goods CSV',ciExportScope:'Active goods only, up to 200. Services are excluded. Duplicate or unsafe names stop export without changing data.',ciExportDone:'Prepared {n} goods. Excluded services: {s}. Not a full backup.',
    pKindLabel:'Type',pTitlePh:'Product name',pTitleEx:'e.g. Cotton T-shirt',pPricePh:'Price (EGP)',pStockPh:'Stock',pDurationPh:'Service duration (minutes)',ciTitle:'Add your catalog from CSV',ciDesc:'Goods in EGP only, up to 200 rows. Review before adding. No existing product changes or external store connection. Add services using the form.',ciTemplate:'Download CSV template',ciFile:'Choose a UTF-8 CSV file',ciPaste:'Or paste the file contents',ciPreviewBtn:'Preview without adding',ciCommitBtn:'Confirm adding reviewed products',ciReview:'Review {n} products. Preview expires in 15 minutes in this session.',ciRow:'Stock {s} · alert threshold {t}',ciReady:'Preview only. No products added yet.',ciDone:'Added {n} products to the local catalog.',ciSize:'Maximum file size: 100 KB.',ciLoaded:'File read. Select preview to review it.',ciUnverified:'Save result unverified. Reload products before retrying.',
    brand: '<img class="oneNestSymbol green" src="/brand-onenest/symbol-green.png" alt=""><img class="oneNestSymbol ivory" src="/brand-onenest/symbol-ivory.png" alt=""><span class="oneNestWord" dir="ltr">OneNest</span>',
    authSub: 'Your Business. All in One Place',
    tabLogin: 'Sign in', tabSignup: 'New account', loginBtn: 'Sign in', signupBtn: 'Create account',
    cpNote: 'Provisioned account: changing the temporary password is required before any use.', cpBtn: 'Change password and continue',
    convMore:'Load older conversations',convReload:'Reload latest',convLoadedScope:'{n} conversations loaded by creation date. Reload for new threads; previews reflect each read, not the full inbox count.',orderMore:'Load older orders',orderReload:'Reload latest',orderLoadedScope:'{n} loaded orders. Reload for new orders; statuses reflect each read. Overview totals use loaded orders only.',fixtureReviewLink: 'Local fixture catalog review (owner only)', compactSource:'Source',compactStatus:'Status',compactActions:'Actions',vOnboarding: 'Store setup', vOverview: 'Home',pointsUnit:'points',homeStoreChoicePending:"This is a preparation entry. Direct connection and sync for this provider are not implemented yet. No key is saved and no account opens here.",homeApiTitle:"Connect a site via API",homeApiScope:"Technical inbound webhook available",homeApiNote:"Create a webhook channel to receive data from your system using a secret shown once. This is not full store sync or sending permission. Do not enter API secrets in chat.",homeSimMessenger:'Simulated Messenger',homeSimWhatsapp:'Simulated WhatsApp',calMonth:"Month",calReload:"Show month",calScope:"Saved schedule times use Cairo timezone. Up to 200 items for this month, not a platform publishing log.",calLoading:"Loading local schedule...",calFailed:"Could not verify the schedule. Old data has been cleared.",calLocalItem:"Local schedule only",calEmpty:"No posts scheduled in this period.",calTruncated:"Only the first 200 items this month are shown. Review plans in Content.", homeWebhookSource:'Inbound webhook, platform not identified',homeLocalSource:'Local simulation, not a platform message',
homeConnectTitle:"Connect your platforms and store",homeConnectIntro:"Start here for direct account connections. Any technical webhook configuration is separate; these cards do not establish its status.",homeNotConnected:"Direct connection unavailable",homeSetup:"Connection setup",homeProviderPending:"Direct connection is not available in this version yet. This card does not open your account or import messages.",homeProviderNeeds:"Platform integration and app approval must be completed before sign-in, account selection and permissions. A simulation or webhook channel is not a connection to this platform.",homeStoreTitle:"Connect your online store",homeStorePending:"Your local catalog and orders are available. External store sync needs a separate integration, credentials and setup. Signing up has not enabled it.",homeAdvanced:"Technical options and local testing",homeAdvancedNote:"You may have a technically configured webhook channel. Review the channels below. That is not a direct account connection or sending permission. Simulation is not a real channel.",homeAdvancedOpen:"Manage webhooks and simulation", vInbox: 'Inbox', vOrders: 'Orders', vProducts: 'Products',
    vContent: 'Content', vLinking: 'Linking', vAssistant: 'Assistant', vSettings: 'Settings', vAccount: 'Account',
    balance: 'Store points balance',
    balanceNote: 'Your balance with the platform for store usage — fully separate from customer payments on orders.',
    docTitle: 'OneNest',
    burgerAria: 'Open sections menu', drawerCloseAria: 'Close sections menu', navCueAria: 'More sections', tenantSelAria: 'Select store',
    previewBadge: 'Structural preview - sample data',
    obSetup: 'Set up your store', obGuide: 'Guidance only, locks no section', obContinue: 'Continue setup',
    statOrders: 'Orders', statConvs: 'Loaded conversations', statAlerts: 'New stock alerts', statBalance: 'Store points balance', statSales: 'Recorded sales',
    allSections: 'All sections', latestOrders: 'Latest 5 orders', latestConvs: 'Latest conversations', latestComments: 'Latest comments',
    cmOv: 'Recorded simulated comments will show here - simulation is labeled, not real Meta linking.', allLink: 'All', allOrdersLink: 'All orders',
    ovPeriodsAria: 'Stats period', pToday: 'Today', p7d: '7 days', p30d: '30 days', pAll: 'All',
    ovPeriodNote: 'Numbers use loaded records in the selected period, not the full history. Lists below show the latest loaded records regardless of period.',
    insWd: 'Sun|Mon|Tue|Wed|Thu|Fri|Sat', insWeek: 'Orders by weekday', insHeat: 'Busy times (weekday x 4-hour block)', 
    insTitle: 'Quick order insights', insNote: 'Computed from the orders loaded now. Numbers reflect only the orders shown.', insEmpty: 'No orders to analyze yet.', insAov: 'Average order', insCancel: 'Canceled share', insLast7: 'Sales, last 7 days', insMix: 'Order status mix', insTop: 'Top products by sales',
    chartTitle: 'Recorded sales - last 14 days', chartNote: 'Computed from the loaded recorded orders, excluding canceled.', chartEmpty: 'No recorded sales in this period yet.',
    needYou: 'Needs you now', needYouEmpty: 'Nothing waiting on you - anything that needs your eye shows up here.',
    needYouStock: '{n} new stock alerts need your eye', needYouPay: '{n} transfers waiting for your review', drawerBalanceLbl: 'Balance',
    vComments: 'Comments', vAds: 'Ads', vCalendar: 'Content calendar', vBookings: 'Bookings', vAutomation: 'Automation', vHelp: 'Help',
    notifAria: 'Notifications', adsNew: 'New campaign', chActive: 'Active', chInactive: 'Paused', vAccountAria: 'Account',
    cmTitle: 'Comments', cmNote: '(labeled simulated events - no real Meta page linking yet)', cmSimBtn: 'Simulate an inbound comment (demo - not a real comment)',
    cmEmpty: 'No comments yet - record a simulated inbound comment to try it.', cmOpen: 'Open', cmResolved: 'Replied (simulation)',
    cmNeedsReply: 'Needs reply',
    cmResolvedFilter: 'Replied locally',
    cmAllFilter: 'All',
    cmReload: 'Reload',
    cmAllChannels: 'All test channels',
    cmFbTest: 'Test Facebook',
    cmIgTest: 'Test Instagram',
    cmTryFake: 'Try a comment with fake data',
    cmPostRef: 'Local post reference',
    cmName: 'Name',
    cmText: 'Comment text',
    cmChannel: 'Channel',
    cmTopLevel: 'Top-level comment',
    cmRecordFake: 'Record test comment and apply rules',
    cmFilterAria: 'Comment filter',
    cmSuperseded: 'Superseded draft, do not approve',
    cmPrivateLocal: 'Private, local only',
    cmPublicLocal: 'Public, local only',
    cmMappedContext: 'Saved test post mapping',
    cmManualContext: 'Product context selected by merchant for testing',
    cmContextPrice: 'Draft price EGP {price}. Not a real post connection.',
    cmAvailableAfter: 'Available for review after {date}. Reload then.',
    cmApprovePrivate: 'Approve private draft locally, no sending',
    cmFakeSource: 'Synthetic source: notification rehearsal. Account and signature are not verified by Meta.',
    cmRegenerate: 'Prepare new drafts using current rules and post mapping',
    cmOldPreserved: 'Earlier replies stay saved. No external message and no regeneration after local approval.',
    cmKind: 'Draft type',
    cmPublicDraft: 'Local public reply',
    cmPrivateDraft: 'Local private message, no sending',
    cmNoMatch: 'No comments match this filter.',
    studioShellTitle: 'Ad preparation studio',
    studioShellLocal: 'Manual and local, not live AI',
    studioShellIntro: 'Save a product brief. Prepare, edit and approve fixed text templates one stage at a time. No image analysis, generated images, voice or video, points charged, campaign launch or external sending.',
    studioShellNew: 'New brief',
    studioShellReload: 'Reload',
    campaignShellTitle: 'Campaign preparation for review only',
    campaignShellIntro: 'Group manual text and media links. Links are not fetched or uploaded. Account and campaign names are unverified labels. No AI, launch or spending.',
    campaignShellNew: 'New preparation',
    campaignShellClose: 'Close preparation editor, discard unsaved changes',
    campaignShellOffline: 'Live campaigns are not connected',
    campaignShellOfflineIntro: 'Ad accounts, media uploads, budgets and live launch are unavailable here. Exporting approved text does not publish it or approve spending.',
    cmDraft: 'Draft', cmDraftAuto: 'Auto draft', cmPosted: 'Posted locally (simulation)', cmReplyPh: 'Write a reply draft...', cmReplyRequired: 'Write the reply text first',
    cmTruncated: 'Only the latest 50 comments are shown - older comments are currently not displayed.',
    cmLoaded:'Loaded: {count}',cmLoadedTruncated:'Loaded: {count}, latest 50 only',cmApprovalUnknown:'The earlier local approval may have completed. Review current state before another attempt.',cmApprovalReview:'Load current state for this reply',cmApprovalRetry:'I reviewed the current draft, approve locally now',cmApprovalObserved:'Current state confirms local approval. No external sending.',cmApprovalReviewReady:'The loaded reply is still a draft. You can choose to approve it locally now.',cmDraftSavedRefreshFailed:'Reply draft saved, but comments could not be refreshed. Reload to review it. No external sending.',cmPostSavedRefreshFailed:'Reply approved locally, but comments could not be refreshed. Reload to review it. No external sending.',cmRefreshOldVisible:'Could not refresh comments. Earlier comments remain visible with unsent text, not a verified current state.',cmRefreshCleared:'Could not verify comments. Old data cleared.',cmReplyNewIntent:'Write a separate new draft. The previous reply may be saved; review replies before saving new text.',cmReplyReviewUnknown:'The previous reply may be saved. Reloading shows current state, not proof the save failed.',cmReplyStartNew:'I reviewed replies, start a new empty draft',cmReplyUnknown:'Result unverified. Reload comments before trying again. No external sending.',cmReplyInvalid:'Reply text is invalid. Use 1 to 2000 characters.',cmReplyForbidden:'Your permissions do not allow saving or approving replies.',cmReplyChanged:'The comment or draft changed. Reload comments and review before trying again.',cmDraftBtn: 'Save reply draft', cmPostBtn: 'Approve and post (simulation)', cmChanFb: 'Simulated Facebook', cmChanIg: 'Simulated Instagram',
    cmSimPost: 'Demo post - winter hoodie', cmSimCommenter: 'Simulated commenter', cmSimBody: 'Is this hoodie available in other colors?',
    cmSimDone: 'Simulated inbound comment recorded (labeled, not real).', cmDraftDone: 'Reply draft saved.', cmPostDone: 'Reply posted locally (simulation) - nothing sent externally.',
    adsTitle: 'Ads', adsSoon: 'Not available yet', adsDesc: 'Meta campaign management is not implemented yet - no ad accounts are linked and no real spend is possible from here right now. Once implemented, campaigns, spend and results will live here.',
    calUpcoming:'Posts coming up',calNoUpcoming:'No upcoming posts yet. Write a post and give it a time and it will show here.',calWeekBtn:'Week',calMonthBtn:'Month',calExplain:'The calendar shows each post on its day. Tap a post to open it.', calTitle: 'Content calendar', calDesc: 'Here you see the posts you gave a publish time, on a month calendar. Publishing is still a test and nothing is sent to any platform.', calGoContent: '+ Write a new post',
    auTitle: 'Alerts and rules', auStockH: 'Stock alerts', auStockD: 'Active: generated automatically when a product reaches the threshold you set.', auAutoH: 'Automatic order confirmation', auAutoD: 'Cap and auto-confirm rules are managed in Settings.', auGo: 'Open',
    auCmH: 'Comment reply draft rules', auCmD: '(a rule creates a draft only - approval and local posting are explicit human actions, nothing is sent externally)',
    auRName: 'Rule name', auRMatch: 'Match text in the comment', auRTpl: 'Reply draft template', auRAdd: 'Add rule',
    auNoRules: 'No rules yet - add one to auto-draft replies on matching comments.', auAdded: 'Rule added.',
    auOn: 'Enable', auOff: 'Disable', auFires: 'Fired {n} times',
    bkTzH: 'Confirm your timezone first', bkTzD: 'Bookings and slots depend on your timezone - we never assume it silently. Pick it and confirm once (you can change it later).',
    bkTzLbl: 'Timezone', bkTzBtn: 'Confirm timezone', bkTzDone: 'Timezone confirmed.', bkTzShort: 'Confirm the timezone above to see slots.', bkTzNoPerm: 'Confirming the timezone needs settings access - ask a settings-authorized colleague to confirm it.',
    bkTitle: 'Service bookings', bkSim: '(recorded local data - no confirmation or reminder is ever sent to the customer)',
    bkService: 'Service', bkNoService: 'No services yet - add a product of type "service" in Products.',
    bkSvcInfoFmt: 'Duration {d} min · capacity {c} per slot · zone {tz}',
    bkAvH: 'Weekly availability windows', bkAvDay: 'Day', bkAvFrom: 'From', bkAvTo: 'To', bkAvAdd: 'Add window',
    bkAvEmpty: 'No availability windows yet - add one for slots to appear.', bkDel: 'Delete',
    bkBoH: 'Blackout periods (holidays/exceptions)', bkBoFrom: 'From', bkBoTo: 'To', bkBoWhy: 'Reason', bkBoAdd: 'Add blackout',
    bkBoEmpty: 'No blackouts.', bkBoTzNote: 'Times are interpreted in your confirmed timezone, not the device zone. A time that does not exist due to DST is rejected with a message; a repeated time books its first occurrence.',
    bkResH: 'Resources (doctors/staff/rooms)', bkResName: 'Resource name', bkResNamePh: 'Dr. Ahmed', bkResAdd: 'Add resource', bkResEmpty: 'No resources yet - without resources the service runs on one implicit lane.', bkResRequired: 'Enter the resource name first.', bkResOff: 'inactive', bkResDeactivate: 'Deactivate', bkResActivate: 'Activate', bkResDeactWarn: 'Resource deactivated - note: it has {n} upcoming bookings that were not auto-canceled. Review them in the list.', bkResLbl: 'Resource', bkResAuto: 'Auto-assign (first available)', bkScopeLbl: 'Scope', bkScopeAll: 'All resources', bkBoOff: 'Disable', bkBoOn: 'Enable', bkBoRequired: 'Set the blackout start and end',
    bkSlotsH: 'Available slots (computed live)', bkSlotsEmpty: 'No available slots in the current booking window - check availability and blackouts.',
    bkFormH: 'Record a booking on the picked slot', bkName: 'Customer name', bkPhone: 'Phone', bkCreateBtn: 'Record booking',
    bkCreated: 'Booking recorded (local - no notification is sent to the customer).', bkRemaining: '{n} left',
    bkListH: 'Recorded bookings', bkListEmpty: 'No bookings yet.',
    bkStPending: 'Pending confirmation', bkStConfirmed: 'Confirmed', bkStCompleted: 'Completed', bkStNoShow: 'No-show', bkStCanceled: 'Canceled',
    bkActConfirm: 'Confirm', bkActCancel: 'Cancel', bkActComplete: 'Complete', bkActNoShow: 'No-show', bkCancelWhy: 'Cancel reason (optional):',
    bkD0: 'Sunday', bkD1: 'Monday', bkD2: 'Tuesday', bkD3: 'Wednesday', bkD4: 'Thursday', bkD5: 'Friday', bkD6: 'Saturday',
    helpTitle: 'Help', helpStart: 'Getting started and store setup', helpLink: 'Channel linking', helpProd: 'Products and stock', helpOrd: 'Orders and payment', helpBal: 'Balance and top-up', helpAst: 'The assistant',
    inboxTitle: 'Inbox', inboxNote: 'Local trial environment · no external messages',
    simBtn: 'New test message',
    newOrder: 'New order', fldProduct: 'Product', fldQty: 'Quantity', fldGov: 'Governorate', fldName: 'Customer name', fldPhone: 'Customer phone',
    fldAddress: 'Detailed address', fldLandmark: 'Landmark (optional)', fldNotes: 'Notes (optional)', fldPayment: 'Payment method',
    payCod: 'Cash on delivery', payVfc: 'Vodafone Cash', payIp: 'InstaPay', fldPayRef: 'Transfer reference (optional)',
    manualNote: 'Manual transfer (Vodafone Cash/InstaPay): the customer reference is only recorded as a claim - marking it paid is yours alone after reviewing your account.',
    calcSummary: 'Calculate summary', ordersTitle: 'Orders', alertsTitle: 'Stock alerts', productsTitle: 'Products', addProduct: 'Add product',
    mpTitle: 'Delegated publishing simulator', mpLocal: 'Local only, nothing sent',
    mpDesc: 'Owner authorization for this simulation does not enable live publishing. The queue stores a copy of the text and re-checks the window, cap and authorization at execution. There is no background publisher or external platform connection.',
    mpStart: 'Window start (your device time)', mpEnd: 'Window end (your device time, up to 31 days)', mpCap: 'Simulation cap per day, Cairo time (1..50)',
    mpEnabled: 'I authorize the local simulation only, within the limits above', mpSave: 'Save simulation authorization',
    mpNote: 'Each save changes the authorization version, voiding the old queue. The executor is not rescheduled from the same content version.',
    mpPlan: 'ID of the plan to enqueue in the simulation', mpEnqueue: 'Enqueue plan in the local queue', mpRun: 'Simulate due now (sends nothing)',
    planTitle: 'Content for review and scheduling', planNote: '(Your own text or a generated mock plan. Local scheduling, no external publishing)',
    manualPostInvalid:'Choose a valid date and enter up to 8000 characters.',manualPostConflict:'This request belongs to different content. Reload plans before retrying.',manualPostSignIn:'Sign in before saving this post.',manualPostForbidden:'Your permissions do not allow saving posts.',manualPostReviewLoadFailed:'Could not load plans. The verified save is unchanged. Reload to review it.',manualPostSavedReviewUnavailable:'Saved without points, but the review could not be loaded. Reload plans to review it.',manualPostNew:'New post after saving',manualPostNewReady:'Write a new post. The next save is a separate request, even for the same text and day.',manualPostTitle:'Write your post without generation or points',manualPostScope:'Merchant-written text. Save for review, then local scheduling at 6 PM Cairo time. No external publishing.',manualPostDay:'Post day',manualPostCaption:'Post text',manualPostSave:'Save for review, no points',manualPostMissing:'Choose a day and enter post text.',manualPostSaved:'Saved for review without points. Review and approve before local scheduling.',manualPostUnknown:'Result unverified. Reload plans before retrying.',
    genPlan: 'Generate week plan (7 captions x 0.2 points at a derived provisional price)',
    chTitle: 'Inbound webhook channels and local simulation channels',
    chDesc: 'A regular channel (inbound webhook) receives messages from an external system via an endpoint with a secret key shown once. A local simulation channel is labeled and trial-only: it has no key and accepts nothing from outside - its synthetic messages enter locally from the inbox.',
    chCreate: 'Create channel', chList: 'Current channels', linkTitle: 'Linking social pages and hosted stores',
    linkDesc: 'Direct linking to Meta pages (Messenger/Instagram), WhatsApp Business and hosted stores is not implemented yet - it needs external apps and credentials at their providers. The webhook channel above is the real path available now.',
    obDesc: 'Guidance steps to prepare the store - completing them locks no section. Derived steps actually happen (adding a product, say) and cannot be checked manually.',
    obDismiss: 'Hide banner for everyone',
    npTitle: 'Assistant - Nabih instructions (sales agent)',
    npDesc: 'Your instructions are added above the platform default and apply to your store only. Safety limits are fixed in code and unaffected by any instructions: prices and totals always come from the catalog, and confirmation and payment go through independent gates no text can change.',
    npLabel: 'Your custom instructions', npSave: 'Save instructions',
    platTitle: 'Platform default (read only)', platNote: 'Edited by the platform owner from their console - shown here for transparency.',
    safetyTitle: 'Fixed safety limits (not editable from any interface)', delegTitle: 'Authorization level',
    delegDesc: 'Full authorization within your limits, or suggestions awaiting your review - not implemented yet. The current assistant only suggests replies and labeled mock offer drafts inside the inbox, and sends nothing and creates no order.',
    teamTitle: 'Team', teamDesc: 'The owner can add members with specific sections only.', doInvite: 'Add member',
    pmcfgTitle:'Payment methods for your customers',pmcfgDesc:'Select methods your store actually accepts. This is not payment verification or a payment-provider connection. Until saved, legacy simulation has no verified merchant payment policy.',pmcfgSave:'Save payment methods',pmcfgConfigured:'Methods declared by the store owner. Payment still needs separate verification.',pmcfgUnknown:'No merchant method policy saved. No method is verified for this store yet.',
    piTitle: 'Transfer receiving details',
    piDesc: 'The agent shares these with the customer when manual transfer is chosen. Payment is marked paid only by you after reviewing your bank account - never from a customer message.',
    piVf: 'Vodafone Cash number', piIp: 'InstaPay address', piCash: 'Cash-on-delivery note (optional)', piSave: 'Save details',
    acTitle: 'Automatic order confirmation',
    acDesc: 'After the customer approves a summary on its exact terms in the conversation, the order is confirmed automatically instead of waiting for you - but only for channel orders, paid cash on delivery or by a transfer you documented yourself, and within these caps. Any failed condition returns the order to your manual confirmation.',
    acEnabled: 'Enable automatic confirmation', acMax: 'Maximum order total (EGP)', acCap: 'Maximum automatic confirmations per hour', acSave: 'Save policy',
    accountTitle: 'Account', logout: 'Sign out', pointsUnit: 'points',
    pointsNote: '1 point = 1 Egyptian pound - top-up validity per platform setting (provisional value, subject to change) - oldest is deducted first',
    topupTitle: 'Top-up request', top500: '500 points for EGP 500', top1000: '1,000 points for EGP 1,000', top2000: '2,000 points for EGP 2,000', top5000: '5,000 points for EGP 5,000',
    doTopup: 'Send top-up request for review', topHist: 'Previous top-up requests',
    errGeneric: 'Something went wrong', amountEGP: 'EGP {n}', ptsUnit: 'points',
    stPending: 'Under review', stApproved: 'Approved', stRejected: 'Rejected',
    infRunBtn: 'Run inference (0.15 points)', infTitle: 'Structured inference drafts',
    infActReply: 'Suggested reply', infActQuote: 'Quote draft', infActBooking: 'Booking offer', infActEscalate: 'Escalated to you',
    infQuoteLine: '{qty} x "{title}" at {price} from the database', infBookingLine: 'Service: "{title}" - slots come from the booking engine on acceptance',
    infGuard: 'Rejected by the text guard - recorded as an escalation with no text', infEscalated: 'Escalated by the provider - no draft',
    infUndeliverable: 'Discarded: the operation was settled by refund during generation - no draft', infDraftOnly: 'Internal draft - never sent',
    infDoneMock: 'Inference draft ready (labeled simulation - not real model output)', infDone: 'Inference draft ready', infReplayed: 'Same message - result replayed with no extra charge',
    infToOrderBtn: 'Use in a new order', infToBookingBtn: 'Use in a new booking',
    infPrefilledOrder: 'Form prefilled from the draft - complete the details and calculate the summary (price and shipping from the server)',
    infPrefilledBooking: 'Form prefilled from the draft - pick a currently available slot and record the booking',
    infProductGone: 'The product/service is no longer available - the draft is not realized',
    usageTitle: 'Usage statement', usageNote: 'Your store point deductions by action and day, and your credit batches with their status - straight from the platform ledgers.',
    topupMore:'Load older topup requests',topupReload:'Reload latest',topupLoaded:'{n} requests loaded by creation date. Status reflects each read; reload for new requests. Not proof of money transfer.',planMore:'Load older plans',planReload:'Reload latest',planLoaded:'{n} plans loaded by creation date; current state at each read. Reload for new plans. Local scheduling, not publishing.',accountPasswordTitle:'Change account password',accountPasswordNote:'Changes your account password across all stores. On success, all previous sessions end and only your new session remains.',accountPasswordCurrent:'Current password',accountPasswordNew:'New password (at least 8 characters)',accountPasswordConfirm:'Confirm new password',accountPasswordSave:'Change password',accountPasswordInvalid:'Enter your current password and a new password of at least 8 characters.',accountPasswordMismatch:'New password confirmation does not match.',accountPasswordWorking:'Changing password. Do not repeat the request.',accountPasswordWrong:'Current password is incorrect. Your password was not changed.',accountPasswordFailed:'Password was not changed. Sign in again to verify before retrying.',accountPasswordUnknown:'Result unverified. Do not repeat the request. Sign in using your new or current password to check.',accountPasswordDone:'Password changed and previous sessions ended. You are in a new session.',usageFrom:'From day (UTC)',usageTo:'Through day (UTC)',usageApply:'Show period',usageReset:'Last 30 days',usageInvalid:'Choose valid start and end dates, with end on or after start.',usageDateNote:'Complete UTC days, including the end date. Credit batches and their status show current values regardless of period.',usageWindow: 'From {from} (inclusive) to {to} (exclusive), UTC', usageTotal: 'Total deductions: {n} points',
    usageByAction: 'Deductions by action', usageByDay: 'Deductions by day', usageBatches: 'Credit batches',
    usageColAction: 'Action', usageColCount: 'Count', usageColPoints: 'Points', usageColDay: 'Day',
    usageColKind: 'Type', usageColRemaining: 'Remaining', usageColExpiry: 'Expiry',
    usageNoExpiry: 'No expiry', usageEmpty: 'No deductions in this period', usageNoBatches: 'No batches',
    helpBookingTitle:'Local service booking from the start',helpBookingNote:'Eight stills after actual steps with synthetic data: service, timezone, availability, slot, entry, local confirmation and reload. Silent Arabic captions, not continuous recording or YouTube. Merchant entry and confirmation do not prove independent shopper consent, payment or an external calendar booking.',helpBookingTranscript:'Add the service with price and duration. In Bookings choose the service, confirm timezone and add an availability window. Pick a slot from date-grouped buttons and enter shopper details. Entry starts pending confirmation. Review the record and confirm locally only after agreeing with the shopper. Reload to verify persistence. No message, payment or external calendar effect occurs.',
    helpVideoTitle: 'Visual guide: add and maintain a product',helpVideoNote:'Silent local walkthrough with Arabic step captions and synthetic data. Not a YouTube video or a real-store operation.',helpVideoTranscript:'Select goods. Enter and review the name, price and stock, then add the product. In the catalog choose Edit name, price and stock, review the values and save. Updates are local and do not change previous order prices.',
    helpTopics: [
  {
    "t": "Getting started and store setup",
    "body": "Start in Store setup. Progress is guidance, not proof of live connection or payment readiness. Members need section access; only the owner manages the team.",
    "steps": [
      "Review all seven steps. Product and alert progress comes from saved data; mark review steps only after doing them.",
      "In Settings save your transfer instructions. Never put passwords or keys in assistant instructions.",
      "Save Nabih instructions in Assistant. For services, add a service, then confirm the timezone and availability in Bookings.",
      "Register a staff account first, then add its email and only the needed sections in Settings. Staff select the store after signing in."
    ]
  },
  {
    "t": "Orders and payment",
    "body": "A local order and verified payment are separate. A summary is not shopper consent, and a transfer claim is not evidence of received funds.",
    "steps": [
      "In Orders choose goods, quantity and governorate; enter shopper name, phone, address and payment method. Calculate the summary.",
      "Review price, shipping and total with the shopper before confirmation. The manual form is merchant-entered, not independent shopper consent.",
      "Channel consent binds the shopper identity to the exact displayed terms. Changed terms require a fresh presentation and consent.",
      "Check the saved order and stock after confirmation. Verify your own account before marking a transfer paid. No online payment or external-store purchase occurs."
    ]
  },
  {
    "t": "Products and stock",
    "body": "The catalog supports goods and services. Stock counts are internal; shopper replies show availability only.",
    "steps": [
      "In Products choose goods and enter name, price and stock, or choose a scheduled service with a duration of 5 to 480 minutes.",
      "For goods set a stock alert threshold. Review the bell and Needs you now when stock reaches it.",
      "Review current values before saving edits. Reload after a conflict rather than overwriting a newer change. Previous order prices do not change.",
      "CSV covers active goods in EGP only, up to 200 rows. Preview makes no change; review then commit. Services use the form and are excluded from export.",
      "In Bookings select the service first, confirm the timezone if prompted, then set availability for that service. Choose an available slot from the date-grouped buttons and enter the shopper. ICS import is a local fixture, not a live calendar connection."
    ]
  },
  {
    "t": "Inbox and channels",
    "body": "A local simulation channel is different from an inbound webhook. Ready-made social connection and actual shopper sending are not available.",
    "steps": [
      "In Channels choose a local simulation channel for testing and create it. It has no key and receives nothing externally.",
      "In Inbox add a test message and select the local channel. Check its label before trying sales or booking assistance.",
      "The generic webhook is a separate technical path with a once-shown secret. Store it securely outside chats and videos, never with shoppers. A key does not prove shopper consent.",
      "Local preparation and cost holds are not sent messages. Real connection still needs implementation, verified assets and authority, not just a password."
    ]
  },
  {
    "t": "Sales assistant and the assistant",
    "body": "Nabih currently uses labeled local templates, not a connected real AI model. Instructions cannot grant payment or sending authority.",
    "steps": [
      "In Assistant review platform defaults and fixed safety boundaries, add store instructions and save.",
      "In a conversation review the shopper message and catalog item before requesting a suggestion or inference draft. Check the displayed points cost; different actions may consume trial points.",
      "A quote or inference draft is not an order. Test closing is restricted to a labeled simulation channel and requires shopper details, presented terms and consent.",
      "For services use booking assistance with an available slot and consent to the exact terms. A local booking is not an external-calendar confirmation."
    ]
  },
  {
    "t": "Content and publishing",
    "body": "Current content generation and publishing are a local exercise. This interface does not post to Facebook, Instagram or TikTok.",
    "steps": [
      "In Content choose a week starting Saturday and generate after reviewing the displayed points cost.",
      "Open the plan, review the text and approve suitable items. Approval does not publish externally.",
      "For simulation only, set a time window and daily cap, save the grant, enqueue the plan and run Simulate due now.",
      "Review queue states. Changing the grant invalidates the old queue. Fixture adapters and workers are not connected background publishing. Comment replies also remain local drafts with human review."
    ]
  },
  {
    "t": "Balance and top-up",
    "body": "Platform points are separate from shopper money. Balances and requests here are local trial records, not proof of a real transfer or collection.",
    "steps": [
      "Open Account to review store points, usage by action and day, and credit batches.",
      "Before a top-up request review the pack and transfer note. The platform operator reviews requests; submitting one does not add points.",
      "Do not send real money based on this exercise. Never enter card details or passwords in transfer notes.",
      "Review request and batch states after operator review. Marking a shopper order paid does not top up platform points, or the reverse."
    ]
  }
],
    custShown: 'Showing {shown} of {total}', custMore: 'Show more', custTruncNote: 'The list is truncated at an explicit limit - continue with Show more', custIncludesDrafts: 'includes drafts and canceled', custPaidVerified: 'Verified paid', custCanceled: '{n} canceled', custSnapshot: 'Snapshot from first load - reopen this section for the latest activity',
    vCustomers: 'Customers', custNote: 'A record aggregated from recorded orders by phone number as stored - not identity verification or account merging.', custOrders: 'Orders: {n}', custTotal: 'Recorded total', custLastOrder: 'Last order', custNone: 'No customers yet - they appear here from recorded orders',
    authTempPass: 'Your account is provisioned with a temporary password - change it now to continue', authNoTenant: 'No business is linked to this account', authPassChanged: 'Password changed - signing you in', vBilling: 'Billing',
    qcCollected: 'Proposed from conversation (deterministic mock reader - unconfirmed): ', qcPayClaim: 'The customer says they paid - unverified claim, verify manually before any financial approval', qcPmVodafone: 'Vodafone Cash', qcPmInstapay: 'InstaPay', qcPmCod: 'Cash on delivery', qcPmOther: 'Other',
    reviewMessages:'Customer messages to review',reviewMessagesAck:'I reviewed the messages and all fields. These are the correct details to present again. Saving is not customer consent.',
    reviseSummary:'Edit existing summary',revisionConsent:'Review and update this existing summary. Changed terms invalidate prior consent. Return to the conversation to present the new terms and request fresh consent. This does not confirm the order.',
    clDetailsReview:'Customer details changed. Review and update the order summary before presenting new terms and requesting fresh consent.',
    clCreated: 'The mock adapter routed the shopper confirmation - a summary order was created through channel gates: {total}', clConfirmed: 'The mock adapter routed the shopper consent to the displayed terms', clPayClaim: 'Payment claim from shopper - no automatic confirmation, verify manually first', clFailed: 'Could not route the confirmation through channel gates - check details', clAwaiting: 'Fields complete - awaiting explicit shopper confirmation', clAwaitingTerms: 'Awaiting shopper consent to the presented terms summary', clClosed: 'This draft is already closed', clNotSim: 'Mock automated closing is only available on labeled simulation channels - this channel is not simulation-labeled', clRepresented: 'Terms changed after being presented - the mock adapter re-presented the current terms; awaiting fresh consent', clbCreated: 'The mock adapter routed the shopper consent to the presented slot - a booking was created (awaiting your confirmation in bookings)', clbBooked: 'A booking already exists for this offer - no duplicate', clbAwaiting: 'The shopper picked a slot and its presentation was recorded - awaiting their explicit confirmation', clbPhone: 'Awaiting the shopper phone number before the booking confirmation summary', clbSlot: 'Awaiting the shopper choosing a specific offered slot, then confirming it', clbChanged: 'The slot offer was renewed after the last recorded presentation - awaiting a fresh choice from the current offer', clbTerms: 'Service terms changed after the presentation - re-presented with current terms; awaiting fresh shopper consent', clbDeclined: 'The shopper declined/canceled the pending presentation - decision recorded; any later booking needs a fresh choice and consent', clbDetails: 'Presentation details (phone number) changed after the presentation - the summary was re-presented with the newest number; awaiting fresh shopper consent', chSimLane: 'Local door: its synthetic messages enter from the inbox - no external endpoint', chSim: 'local simulation', chSimLabel: 'Labeled local simulation channel - for trial sales closing only, not a real channel', chSimNoSecret: 'Local simulation channel: it has no key and accepts nothing from outside - its synthetic messages enter locally and labeled from the inbox.',
    capMockNote: ' - (demo mock text, not a real model)', capLiveNote: ' - (configured AI provider)', capBalSuffix: ' · Balance: ',
    payMarkedPaid: 'Marked paid after your account review', payMarkedRejected: 'Marked payment rejected', payStaleSuffix: ' - recalculate the summary before confirming',
    odLoading: 'Checking order details...', odFetchErr: 'Could not verify order details. Retry before relying on any number or status.',
    npStoredConfirmed:'Custom instructions are confirmed saved. The current text may include newer unsaved edits.',npSaving:'Saving the current text...',npSaveUnknown:'Save result unverified. Keep your text and reload instructions to review before trying again.',npSavedNewerDraft:'The earlier text was saved. Your newer edits here are not saved yet.',npForbidden: 'The settings section is not granted to you - ask the store owner', npLoadErr: 'Could not load the instructions', npDefault: 'You are currently using the platform default only - add your customization and it will be layered on top', npLastSave: 'Last saved {ts}', npPlatformDefault: '(Software default - the platform owner has not customized it yet)\n\n', npSaved: 'Instructions saved - they apply to the assistant from now on',
    rcH: 'External calendar conflicts', rcSim: '(local fixture import - no live calendar connected)', rcD: 'An imported overlap never cancels the booking automatically. Rebooking is your local choice, not fresh customer consent or a notification. Review the slot before resolving.', rcSrcLabel: 'Source name', rcSrcAdd: 'Add source', rcSrcEmpty: 'No sources - add one, then import a fixture ICS text.', rcSrcNone: 'No sources', rcSrcRequired: 'Add a source first', rcPickSrc: 'Source', rcIcs: 'Fixture ICS text (UTC Z times only). Each import is a full source snapshot: changed times free the old slot and block the new one; omitted/cancelled events remove their block. Automatic closure settles nothing: the conflict resurfaces. Only your own resolution suppresses, and only for the exact event and booking intervals you adjudicated - any change in either opens a new item', rcImportBtn: 'Import', rcImported: 'New {i}, updated {u}, unchanged {x}, removed {r}, conflicts opened {c}, closed {cl}', rcKindFixture: 'local fixture import', rcItemsEmpty: 'No open conflicts for this service.', rcBookingAt: 'Booking', rcBusyAt: 'External event', rcDismiss: 'Dismiss with note', rcCancelB: 'Cancel booking', rcRebook: 'Rebook', rcNotePh: 'Note/reason...', rcSlotRequired: 'Pick the new slot', rcDone: 'Resolved',
    catalogAmbiguous: 'The name matches multiple products or services. The merchant needs to give them distinct names before an order or booking. No item was selected automatically (mock).',
    convSuggBtn: 'Suggest a reply (mock)', convSalesBtn: 'Sales assistant (mock)', convBookingBtn: 'Booking assistant (mock)', convActionsNote: 'Local simulation (mock), no external sending. Reply suggestions are review drafts. Sales and booking assistants can create test records after the required confirmations. Inference: 0.15 points at a planned reference price.', boOffer: 'Slot offer', boSlots: 'Offered slots (snapshot at creation - counts are as of that moment, no capacity held)', boFooter: 'Slot snapshot for display only - not a booking and no capacity held; the booking passes through its own gates and the slot is recomputed then · {ts}', boBookingLinked: 'Converted to booking {id} - status: {status}', baReady: 'Slot offer prepared - review it below (not a booking)', baNoOffer: 'No offer: no matching service or no available slots (or timezone unconfirmed)',
    qpPrepareBtn: 'Prepare shopper reply (local simulation)', qpPrepared: 'Local envelope prepared — review the operation status below (nothing actually sent)', qpDuplicate: 'An operation already exists for this quote', qpOrderLinked: 'Converted to order {id} - status: {status}', lsOrderLinked: 'Quote converted to order {id} - {status}',
    qfGov: 'Governorate', qfPhone: 'Phone number', qfAddress: 'Address details', qfName: 'Customer name', qfPayment: 'Payment method', qfQty: 'Quantity', qfCity: 'City',
    qstOpen: 'Open', qstSuperseded: 'Superseded by a newer one', qstCancelled: 'Cancelled',
    qdDraft: 'Offer draft', tagMock: '(mock)', qdShip: ' + shipping {amount}', qdTotal: ' = <b>{amount}</b>', qdMissing: 'Missing fields (heuristic detection, not verification): {fields}', listSep: ', ', qdFooter: 'Draft for display only - not an order, no stock deduction, no price lock; the order passes through its own gates · {ts}',
    lsLoading: 'Checking local preparation...', lsForbidden: 'Local preparation status is available to the store owner only.', lsInvalid: 'Could not verify preparation status. Do not treat it as sending or delivery.', lsTitle: 'Prepared reply status (local test only)', lsSub: 'No live sending channel is connected. These states do not prove a message reached the customer or that funds were actually held.',
    lsStPrepared: 'Reply prepared locally, not sent', lsStLeased: 'Held for a local test, not a send', lsStUnknown: 'Unknown outcome, automatic resend is forbidden', lsStAccepted: 'Local test acceptance only, not a delivery', lsStRejected: 'Local test rejection', lsStCancelled: 'Local preparation cancelled', lsStDelivered: 'Local state, not documented as delivered', lsStRead: 'Local state, not documented as read', lsStFallback: 'Unknown state, needs review',
    lsWRevoked: 'Local grant revoked', lsWStopped: 'Stopped due to cost limit or conflict', lsWExpired: 'Grant window expired', lsWChanged: 'Grant version changed', lsWCatalog: 'Price, product or stock changed; a fresh check is required', lsWNewer: 'A newer message exists; the saved reply is stale', lsWReview: 'Review required; no automatic reconciliation', lsWUncertain: 'Cost unresolved; the local hold is not released automatically',
    lsCostHeld: 'Local cost hold recorded', lsCostSettled: 'Test settlement only', lsCostReleased: 'Test hold released, not an actual refund', lsCostFallback: 'Cost unverified', lsLocalOnly: 'Local only · no send authorization', lsEmpty: 'No prepared reply for this conversation. An offer draft alone does not mean a message was prepared or sent.',
    saReady: 'A mock-tagged offer draft is ready - display only, it does not create an order', saNoIntent: 'No clear product intent in the last message',
    plPickWeek: 'Pick the week start (Saturday)', plDup: 'The plan already exists with the same key', plCreated: 'Plan generated (mock-tagged)', plWeekRow: 'Week of {week}', plNoPlans: 'No plans yet',
    plStDraft: 'Draft', plStApproved: 'Approved', plStScheduled: 'Scheduled (local)',
    dSat: 'Saturday', dSun: 'Sunday', dMon: 'Monday', dTue: 'Tuesday', dWed: 'Wednesday', dThu: 'Thursday', dFri: 'Friday',
    piStPending: 'Pending', piStApproved: 'Approved', piStRejected: 'Rejected', piStScheduled: 'Scheduled (local)', piLocalTime: 'Local time: {ts}', piApproveBtn: 'Approve this text', plApproveScheduleBtn: 'Approve the plan and schedule it locally (no actual publishing)', plScheduledMsg: 'Scheduled locally - tagged, no external publishing',
    mpLoadErr: 'Could not load the publishing simulator', mpPolicyOn: 'Simulation grant enabled, version {gen}. No live publishing.', mpPolicyOff: 'Simulation grant paused, version {gen}. No live publishing.', mpNoPolicy: 'No simulation grant set yet. Live publishing is not connected.',
    mpStQueued: 'In the local queue', mpStSimulated: 'Simulated only', mpStSkipped: 'Not executed',
    mpRDisabled: 'Grant paused', mpRPolicyChanged: 'Grant version changed', mpROutsideWindow: 'Outside the grant window', mpRContentChanged: 'Text changed or item rejected', mpRDailyCap: 'Daily cap reached', mpRAlreadySim: 'This version was simulated before', mpRLocalMock: 'Local simulation only', mpRUnknown: 'Unknown reason, needs review', mpRPending: 'Local execution not due yet',
    mpConnErr: 'Connection failed. We could not verify the grant.', mpRunMsg: 'Simulation only: {processed} executed locally, {skipped} skipped. No external sending.', mpEnqueueMsg: '{queued} items added to the local queue, without sending.', mpPolicySaved: 'Simulation grant saved only.', mpOpErr: 'Operation failed', mpConnErr2: 'Connection lost. The result is unverified; reload the status before retrying.', mpBadDates: 'Enter a valid start and end',
    chRevoke: 'Disable', chNone: 'No channels yet', chCreated: 'Channel created. The key is shown once only - copy it now.', chSimCreated: 'Simulation channel created - it has no key; enter synthetic messages locally from the inbox.', chSecretBox: 'Secret key (it will not be shown again):', chSecretHow: 'Send it in the {hdr} header with every POST to {endpoint} with a JSON body containing customerName, body and eventId (a unique event identifier that prevents duplicates).', chRevoked: 'Channel disabled immediately - its key no longer works',
    inboxSuggMock: 'Suggestion (mock, not sent)', inMsgSuggMock: 'The suggestion is mock-tagged - a merchant reference only, never sent', orderTitleUnrecorded: 'Product name at order time was not recorded', odTitle: 'Order details', odProduct: 'Product', odUnitQty: 'Unit price × qty', odShipping: 'Shipping ({gov})', odTotalRecorded: 'Recorded total', odCustomer: 'Customer', odAddress: 'Address', odNoAddress: 'No detailed address recorded', odNotes: 'Notes', odConsent: 'Terms consent', odPayment: 'Payment', odSource: 'Source',
    odConsentSummary: 'Customer terms consent is not recorded yet - the order is a summary awaiting consent, then your confirmation', odConsentAt: 'Customer terms consent recorded at {dt} - awaiting your confirmation', odConsentNoDt: 'Customer terms consent recorded - awaiting your confirmation', odConsentCanceledAt: 'Order canceled - customer consent was recorded at {dt}', odConsentCanceledNo: 'Order canceled - no customer consent recorded', odConsentRecorded: 'Customer terms consent recorded at {dt}', odConsentMissing: 'No customer consent recorded - confirmed from the merchant dashboard',
    odProvChannel: 'Arrived via an inbound channel', odProvManual: 'Created manually from the merchant dashboard', odProvConv: 'Linked to an inbound conversation', odProvQuote: 'Based on a tagged quote draft', odProvHandle: 'Shopper handle: {h}',
    odPayRef: 'Transfer reference sent by the customer: {ref} - a claim to review in your account before marking paid', odPayVerifiedAt: 'You recorded receiving the amount at {dt}', odOverride: '⚠ Confirmed without confirmed collection at {dt} - documented decision to ship before payment proof',
    odMetaCreated: 'Created at {dt}', odMetaSummary: ' · last summary {dt}', odMetaStatus: ' · status: {s}', odMetaId: 'Order ID: {id}', odMetaTerms: ' · terms fingerprint: {fp}… (technical matching, not payment proof)', odLocalNote: 'Locally recorded data only - confirming receipt of funds and actual delivery is your responsibility outside the platform for now.',
    ostSummary: 'Summary awaiting confirmation', ostCustomerConfirmed: 'Customer confirmed - awaiting your confirmation', ostConfirmed: 'Confirmed', ostShipped: 'Shipped', ostDelivered: 'Delivered', ostCanceled: 'Canceled',
    paysUnpaid: 'Unpaid', paysAwaiting: 'Awaiting your verification of the transfer', paysVerified: 'Paid', paysRejected: 'Payment rejected',
    noTopups: 'No requests yet', noProducts: 'No products yet', noAlerts: 'No alerts - set a threshold for each product from the products list',
    noOrders: 'No orders yet', noOrdersOv: 'No orders yet - add a product, then record your first order', noConvs: 'No conversations yet',
    topDone: 'Top-up request recorded; platform management will review it (review date not set yet)', memAdded: 'Member added successfully', prodAdded: 'Product added', pKindGoods: 'Goods product', pKindService: 'Scheduled service',
    prodServiceMeta:'EGP {price} · service {duration} min', lowStock: 'Low stock', prodMeta: 'EGP {price} - stock {stock}', thPh: 'Alert threshold', saveTh: 'Save threshold', capMock: 'Caption (demo)',
    thCleared: 'Alert threshold removed', thNow: 'Alert threshold now {n}',
    badgeNew: '{n} new', alertMeta: '{stock} left (threshold {th})', readDone: 'Read', markRead: 'Mark read',
    summaryUpdated: 'We updated your existing draft - ', summaryReview: 'Review the summary, then confirm - prices are calculated on the server',
    payLineCod: 'Payment: {m}', payLineTransfer: 'Payment: {m} - recorded as "awaiting your verification" and marked paid only by you after reviewing your account',
    sumCustomer: 'Customer', sumPriceQty: 'Price x quantity', sumShipping: 'Shipping ({gov})', sumOther: 'Other',
    sumShippingVal: 'EGP {n} - provisional value', sumTotal: 'Total',
    confirmBtn: 'Confirm order and deduct stock', discardBtn: 'Discard draft',
    staleShort: 'Order details changed - recalculate the summary before confirming', staleLong: 'Order details changed since the summary was shown - recalculate it before confirming',
    confirmAlready: 'Order already confirmed (no double deduction)', confirmDone: 'Order confirmed and stock deducted',
    confirmUnpaidBtn: 'Confirm shipping without confirmed payment (your responsibility)',
    needsAddress: 'Enter the detailed address in the form, then confirm - ', draftClosedSuffix: ' - clear the form and start over',
    orderCanceled: 'Order canceled', orderCancelFail: 'Could not cancel', newOrderReady: 'Form ready for a new order', draftDiscarded: 'Draft discarded',
    govChoose: 'Choose governorate...', govMissing: 'Choose the governorate from the list first - shipping is calculated from it',
    membersOwnerOnly: 'Adding members and editing details is from the owner account only', settingsRO: 'Could not verify permission - settings are read-only for now',
    piRO: 'Read only - editing is from the owner account', piAuditLine: 'Last edit {date} - {n} edits recorded', piSaved: 'Details saved',
    acLast: 'Last edit {date}', acDefault: 'Default: disabled - every confirmation is manual until you enable the policy',
    acLogH: 'Latest automatic confirmations:', acLogRow: 'Order {id} - EGP {total} - {date}', acNums: 'Enter valid numbers for the caps', policySaved: 'Policy saved',
    custRef: 'Customer reference: {ref} (a claim to review in your account)', paidArrived: 'Amount received', paidNotArrived: 'Not received',
    noAddr: 'No detailed address - completed before confirmation', cancelOrderBtn: 'Cancel order',
    overrideLine: 'Warning: confirmed without confirmed payment - recorded {date}', fullDetails: 'Full details',
    simArrived: 'A simulation message arrived (labeled - not from a real channel)',
    obStepsLbl: '{done}/{total} steps', obComplete: 'Setup complete - all steps done', obUnverified: 'Progress unverified',
    obConfirm: 'Confirm', obUndo: 'Undo confirmation', obSettingsOnly: 'Confirmation is for the settings section', obGo: 'Go to section',
    obDerived: 'Happens automatically, not by checking', obDonePill: 'Done', obLeftPill: 'Pending',
    obLoadFail: 'Could not load setup', obConfirmed: 'Confirmation recorded', obUnconfirmed: 'Confirmation removed',
    obDismissedMsg: 'Banner hidden for everyone. Your progress is saved; return via "Store setup" in the menu',
    obkStoreProfile: 'Review your store details and payment instructions', obkFirstProduct: 'Add your first product',
    obkStockAlert: 'Set a stock alert threshold for at least one product', obkNabihPrompt: 'Customize Nabih instructions for your store',
    obkPaymentInstructions: 'Record transfer receiving details (Vodafone Cash/InstaPay/cash)',
    obkChannelLink: 'Link a message channel (demo webhook until live channels are approved)',
    obkQuotesBoundary: 'I acknowledge that Nabih quote drafts are not orders, deduct no stock and fix no price',
    ph: {assistantTrialPh:'Ask about a product from your store',inboxSearchPh:'Customer name or latest message', pass: 'Password', emailPh: 'Email', oAddressPh: 'Street/building/floor', pTitlePh: 'Product name',pTitleEx:'e.g. Cotton T-shirt', pPricePh: 'Price (EGP)', pStockPh: 'Stock', pDurationPh: 'Service duration (min)', mpPlanPh: 'Pick a plan from the list below, then use its ID', chNamePh: 'Channel name (e.g. my site)', npPh: 'Example: reply in a short friendly tone, and remind the customer of the 14-day exchange policy', memEmailPh: 'Member email (must be registered)', topNotePh: 'Transfer note (transaction number / wallet)', suName: 'Your name (optional)', suBiz: 'Business name', suPass: 'Password (8+ characters)', cpCur: 'Temporary password', cpNew: 'New password (8+ characters)' },
  },
};
const hdRoot = document.documentElement;
function hdApplyLang(lang) {
  const d = HD_I18N[lang] || HD_I18N.ar;
  hdRoot.lang = lang;
  hdRoot.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i18n]').forEach((el) => { if (d[el.dataset.i18n] != null) el.textContent = d[el.dataset.i18n]; });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => { if (d[el.dataset.i18nHtml] != null) el.innerHTML = d[el.dataset.i18nHtml]; });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => { if (d.ph[el.dataset.i18nPh] != null) el.placeholder = d.ph[el.dataset.i18nPh]; });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { if (d[el.dataset.i18nAria] != null) el.setAttribute('aria-label', d[el.dataset.i18nAria]); });
  const other = lang === 'ar' ? 'EN' : 'ع';
  ['langToggle', 'langToggle2'].forEach((id) => { const b = $(id); if (b) b.textContent = other; });
  try { localStorage.setItem('hd-lang', lang); } catch {}
  renderDynamic();
}
const dtLocale = () => (hdRoot.lang === 'ar' ? 'ar-EG' : 'en-GB');
// Fixed help routing is structural metadata, never translated user copy.
const HELP_TOPIC_ROUTES = [
  {id:'setup',views:['onboarding','settings','assistant','bookings']},
  {id:'orders',views:['orders','inbox']},
  {id:'catalog',views:['products','bookings']},
  {id:'channels',views:['linking','inbox']},
  {id:'assistant',views:['assistant','inbox']},
  {id:'content',views:['content','calendar','comments']},
  {id:'balance',views:['account']},
];
function renderHelp() {
  const box = $('helpTopics');
  if (!box) return;
  const topics = ((HD_I18N[hdRoot.lang] || HD_I18N.ar).helpTopics || []).map((copy,i)=>({...copy,...HELP_TOPIC_ROUTES[i]}));
  const openLabel = hdRoot.lang === 'en' ? 'Open section' : 'افتح القسم';
  const mediaNote = hdRoot.lang === 'en' ? 'Silent screen tour with Arabic captions and synthetic data. Not a continuous task recording, YouTube video or live operation.' : 'جولة شاشات صامتة بعناوين عربية وبيانات توضيحية. ليست تسجيل تنفيذ متصلًا ولا فيديو يوتيوب ولا عملية حقيقية.';
  box.innerHTML = `<details class="msgBox"><summary><b>${tr('helpVideoTitle')}</b></summary><p class="mut">${tr('helpVideoNote')}</p><video controls preload="metadata" poster="/help/catalog-walkthrough-poster.png" width="100%" aria-label="${tr('helpVideoTitle')}"><source src="/help/catalog-walkthrough.webm" type="video/webm"></video><p>${tr('helpVideoTranscript')}</p></details>` + topics.map((t) =>
    `<details class="msgBox helpTopic" data-help-topic="${esc(t.id)}"><summary><b>${esc(t.t)}</b></summary><p class="mut prewrap">${esc(t.body)}</p><ol>${t.steps.map(step=>`<li>${esc(step)}</li>`).join('')}</ol><div class="row wrap">${t.views.map(view=>`<button class="ghost" data-action="showView" data-view="${esc(view)}">${openLabel}: ${esc(tr(({onboarding:'obSetup',settings:'vSettings',assistant:'vAssistant',bookings:'vBookings',orders:'vOrders',inbox:'vInbox',products:'vProducts',linking:'vLinking',content:'vContent',calendar:'vCalendar',comments:'vComments',account:'accountTitle'})[view]))}</button>`).join('')}</div>${t.id==='catalog'?`<h3>${tr('helpBookingTitle')}</h3><p class="mut">${tr('helpBookingNote')}</p><video controls preload="none" width="100%" poster="/help/booking-walkthrough-poster.png" aria-label="${tr('helpBookingTitle')}"><source src="/help/booking-walkthrough.webm" type="video/webm"></video><p>${tr('helpBookingTranscript')}</p>`:`<p class="mut small">${esc(mediaNote)}</p><video controls preload="none" width="100%" poster="/help/${esc(t.id)}-tour-poster.png" aria-label="${esc(t.t)}"><source src="/help/${esc(t.id)}-tour.webm" type="video/webm"></video>`}</details>`
  ).join('');
}
const tr = (key, vars) => {
  const dl = HD_I18N[hdRoot.lang] || HD_I18N.ar;
  let s = dl[key] != null ? dl[key] : (HD_I18N.ar[key] != null ? HD_I18N.ar[key] : key);
  if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
  return s;
};
function renderDynamic() {
  if(typeof localizeCommentConfigLabels==='function')localizeCommentConfigLabels();
  if(typeof localizeStudioImageAndList==='function')localizeStudioImageAndList();
  if(typeof localizeCampaignLabels==='function')localizeCampaignLabels();if(typeof adsRelocalize==='function')adsRelocalize();
  if(typeof localizeStudioStages==='function')localizeStudioStages();
  if(typeof localizeStudioBriefForm==='function')localizeStudioBriefForm();
  renderComments(true);
  if(typeof renderAssistantTrial==='function')renderAssistantTrial();
  document.querySelectorAll('.nabihContext').forEach(el=>{const scope=el.dataset.nabihScope,name=CONTEXT_NAMES[scope]?.[hdRoot.lang==='en'?1:0];if(name){el.querySelector('summary').lastChild.textContent=' '+(hdRoot.lang==='en'?'Nabih':'نبيه')+' · '+name;el.querySelector('button').textContent=hdRoot.lang==='en'?'Save instructions':'حفظ التعليمات';}});
  if ($('dashView').classList.contains('hidden')) return;
  for (const [id,m] of localizedMessages) { if(m.authGen!==authGen || m.tenantId!==tenantId) { localizedMessages.delete(id); continue; } const el=$(id); if(el) { el.textContent=tr(m.key,m.vars); el.className='msg '+(m.ok?'ok':'err'); } }
  if ($('dashView').classList.contains('hidden')) return;
  if(contentCalendarData)renderContentCalendar();
  if (lastTopups) renderTopups();
  if (lastPlanRows) renderPlans();
  if (lastStatement) renderUsageStatement();
  if (lastInfRuns) renderInferenceRuns();
  if (!hdPreview) renderProducts();
  if (lastAlertsData) renderAlerts();
  if (!hdPreview) { renderOrders(); renderOvOrders(); }
  if (lastConvRows) renderConvs();
  if (lastOb) renderOnboarding();
  if (catalogPreview) renderCatalogPreview();
  if (catalogStatus) msg('ciMsg',tr(catalogStatus.key,catalogStatus.args),catalogStatus.ok);
  if (lastGovRates) renderGovernorates();
  if(!$('view-help').classList.contains('hidden'))renderHelp();
  renderCustomers();
  if(bkSetup)renderBkAll();
  if(typeof renderMerchantRehearsal==='function')renderMerchantRehearsal();
  if (openConv) openConversation(openConv);
  if (openPlanId) openPlan(openPlanId);
  const vc = $('view-content');
  if (vc && !vc.classList.contains('hidden')) loadMockPublish();
}
function hdApplyTheme(theme) {
  hdRoot.dataset.theme = theme;
  const ic = theme === 'dark' ? '☀' : theme === 'classic' ? '◐' : '☾';
  ['themeToggle', 'themeToggle2'].forEach((id) => { const b = $(id); if (b) b.textContent = ic; });
  try { localStorage.setItem('hd-theme', theme); } catch {}
}
let hdLang = 'ar', hdTheme = 'light';
try {
  hdLang = localStorage.getItem('hd-lang') || 'ar';
  hdTheme = (['light','dark','classic'].includes(localStorage.getItem('hd-theme')) ? localStorage.getItem('hd-theme') : '') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
} catch {}
const hdQ = new URLSearchParams(location.search);
const hdPreview = hdQ.get('shellPreview') === '1';
if (hdQ.get('tab') === 'signup' && !token) showTab('signup');
if (['ar', 'en'].includes(hdQ.get('lang'))) hdLang = hdQ.get('lang');
if (['dark', 'light', 'classic'].includes(hdQ.get('theme'))) hdTheme = hdQ.get('theme');
hdApplyLang(hdLang);
hdApplyTheme(hdTheme);
['langToggle', 'langToggle2'].forEach((id) => { const b = $(id); if (b) b.addEventListener('click', () => hdApplyLang(hdRoot.lang === 'ar' ? 'en' : 'ar')); });
['themeToggle', 'themeToggle2'].forEach((id) => { const b = $(id); if (b) b.addEventListener('click', () => hdApplyTheme(({ light: 'dark', dark: 'classic', classic: 'light' })[hdRoot.dataset.theme] || 'light')); });

// معاينة هيكلية محلية (?shellPreview=1): تعرض الغلاف ببيانات ثابتة موسومة، بلا أي نداء للخادم.
const hdView = hdQ.get('view');
if (hdView && document.getElementById('view-' + hdView)) showView(hdView);
if (hdPreview) {
  // لقطات المعاينة تُؤخذ لحظة التحميل: عطّل الانتقالات حتى لا تظهر الألوان في منتصف التحول.
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '*{transition:none!important;animation:none!important}' }));
  $('authView').classList.add('hidden');
  $('dashView').classList.remove('hidden');
  $('previewBadge').classList.remove('hidden');
  $('bizName').textContent = 'متجر تجريبي';
  $('userEmail').textContent = 'preview@example.com';
  if ($('duName')) { $('duName').textContent = 'متجر تجريبي'; $('duSub').textContent = 'preview@example.com'; $('duAvatar').textContent = 'p'; }
  $('accountInfo').textContent = 'preview@example.com';
  $('tenantSel').innerHTML = '<option>متجر تجريبي</option>';
  $('balance').textContent = '20';
  if ($('ovSales')) $('ovSales').textContent = tr('amountEGP', { n: 850 });
  $('ovOrders').textContent = '2';
  $('ovConvs').textContent = '1';
  $('ovBalance').textContent = '20';
  if ($('drawerBalanceVal')) $('drawerBalanceVal').textContent = '20';
  const pConf = `<span class="pill">${tr(OSTATUS.confirmed)}</span>`;
  $('ovOrdersList').innerHTML = `<div class="row m6c"><span><bdi>تيشيرت قطني</bdi> ×2</span><span class="mut">${tr('amountEGP', { n: 500 })} · <bdi>أحمد محمد</bdi></span>${pConf}</div><div class="row m6c"><span><bdi>هودي شتوي</bdi> ×1</span><span class="mut">${tr('amountEGP', { n: 350 })} · <bdi>سارة علي</bdi></span>${pConf}</div>`;
  $('ovConvsList').innerHTML = '<div class="row m6p"><span><bdi>عميل محاكى 1</bdi></span><span class="mut"><bdi>الهودي بكام؟</bdi></span></div>';
  if ($('ovCommentsList')) $('ovCommentsList').innerHTML = '<div class="row m6p"><span><bdi>معلّق محاكى 1</bdi></span><span class="mut"><bdi>الهودي متوفر بأي ألوان؟</bdi></span></div>';
  $('channelList').innerHTML = `<div class="row m6c"><span>موقعي</span><span class="mono">/api/channels/chn_preview/inbound</span><span class="pill">${tr('chActive')}</span></div>`;
  $('prodList').innerHTML = `<div class="row m6c lowStock"><span><bdi>تيشيرت قطني</bdi> <span class="pill warn">${tr('lowStock')}</span></span><span class="mut">${tr('prodMeta', { price: 250, stock: 3 })}</span></div>`;
  $('alertList').innerHTML = `<div class="row m6c unread"><span><bdi>تيشيرت قطني</bdi></span><span class="mut">${tr('alertMeta', { stock: 3, th: 5 })}</span><button class="ghost w90" type="button">${tr('readDone')}</button></div>`;
}

const CM_CONFIG_LABELS={"r0": ["قواعد نبيه للتعليقات", "Nabih comment rules"], "r1": ["أول قاعدة مفعّلة تنطبق هي اللي تجهّز الرد. محاكاة محلية فقط: لا نشر تلقائي، لا رسالة خارجية، ولا خصم رصيد.", "The first matching enabled rule prepares the draft. Local simulation only: no automatic posting, external message or credit charge."], "r2": ["لو فعّلتها، القواعد القديمة في قسم الأتمتة مش هتتطبق على التعليقات الجديدة. القواعد هنا لها الأولوية حتى عند إيقافها.", "Legacy Automation rules do not apply to new comments when this configuration is active. These rules take priority even when paused."], "r3": ["قالب سؤال السعر", "Price question template"], "r4": ["رد على الكل", "Reply to all"], "r5": ["قاعدة جديدة", "New rule"], "r6": ["احفظ الترتيب والإعدادات", "Save order and settings"], "r7": ["إلغاء التعديلات وإعادة التحميل", "Discard changes and reload"], "r8": ["معاينة القواعد المحفوظة بدون تسجيل تعليق", "Preview saved rules without recording a comment"], "r9": ["اسم العميل", "Customer name"], "r10": ["التعليق", "Comment"], "r11": ["القناة", "Channel"], "r12": ["فيسبوك تجريبي", "Test Facebook"], "r13": ["إنستجرام تجريبي", "Test Instagram"], "r14": ["مرجع منشور محلي محفوظ، اتركه فارغًا للسياق اليدوي", "Saved local post reference, leave blank for manual context"], "r15": ["اعرض النتيجة المحفوظة", "Show saved result"], "r16": ["اسم القاعدة", "Rule name"], "r17": ["كل القنوات التجريبية", "All test channels"], "r18": ["المطابقة", "Match"], "r19": ["كل التعليقات", "All comments"], "r20": ["كلمات معينة", "Specific words"], "r21": ["الكلمات، افصل بفاصلة", "Keywords, separated by commas"], "r22": ["ردود علنية، كل سطر صيغة مختلفة", "Public replies, one variant per line"], "r23": ["بداية رسالة خاصة، مسودة منفصلة", "Private message opening, a separate draft"], "r24": ["المتغيرات: {first_name} اسم العميل الأول، {full_name} الاسم كامل. الرد العادي لا يضيف سعرًا. سياق المنتج بالأسفل اختيار تجريبي صريح وليس ربط منشور حقيقي.", "Variables: {first_name} customer first name, {full_name} full name. Default replies add no price. Product context below is an explicit test choice, not a real post connection."], "r25": ["ردود علنية لسياق المنتج، كل سطر صيغة", "Product-context public replies, one variant per line"], "r26": ["رسالة خاصة لسياق المنتج، مسودة محلية", "Product-context private message, a local draft"], "r27": ["المتغيرات الإضافية: {product_name} اسم المنتج، {product_price} سعر حالي بالجنيه. لا تأكيد مخزون أو شحن أو أوردر. المسودات القديمة تُمنع لو تغيّرت بيانات المنتج.", "Extra variables: {product_name} product name, {product_price} current EGP price. No stock, shipping or order confirmation. Old drafts are blocked if product facts change."], "r28": ["تأخير الإتاحة للمراجعة", "Review availability delay"], "r29": ["التأخير يمنع الاعتماد المحلي قبل الموعد. لا يوجد إرسال أو تنفيذ تلقائي عند انتهائه.", "The delay blocks local approval until the stated time. No sending or automatic action happens when it ends."], "r30": ["لفوق", "Move up"], "r31": ["لتحت", "Move down"], "r32": ["احذف من الإعدادات", "Remove from settings"], "r33": [" القاعدة مفعّلة", "Rule enabled"], "r34": [" التعليقات الأساسية فقط", "Top-level comments only"], "r35": [" رد مختلف عند اختيار سياق منتج تجريبي", "Use a different reply for test product context"], "r36": [" تعليق أساسي", "Top-level comment"], "m0": ["سياق منتج للاختبار المحلي فقط، ليس ربطًا بمنشور", "Product context for local testing only, not a post connection"], "m1": ["بدون منتج، الرد العادي", "No product, default reply"], "m2": ["ربط منشور بسلعة، محلي تجريبي", "Map a post to a product, local test only"], "m3": ["مرجع يكتبه التاجر للاختبار فقط. ليس إثبات منشور أو حساب على ميتا. التعليق التجريبي بنفس القناة والمرجع يستخدم السلعة المحفوظة تلقائيًا.", "Merchant-entered test reference only. Not proof of a Meta post or account. A test comment with the same channel and reference automatically uses the saved product."], "m4": ["القناة", "Channel"], "m5": ["فيسبوك تجريبي", "Test Facebook"], "m6": ["إنستجرام تجريبي", "Test Instagram"], "m7": ["مرجع المنشور المحلي", "Local post reference"], "m8": ["احفظ ربط المنشور التجريبي", "Save test post mapping"], "m9": ["تجربة إشعار تعليقات مصطنع، بلا ربط حساب", "Synthetic comment notification rehearsal, no account connection"], "m10": ["الخادم يولّد توقيع اختبار فقط. ليس تحققًا من ميتا أو استقبالًا حقيقيًا. لا نشر ولا إرسال ولا تكلفة.", "The server makes a test signature only. Not Meta verification or a real notification. No posting, sending or cost."], "m11": ["قناة الاختبار", "Test channel"], "m12": ["إنستجرام مصطنع", "Synthetic Instagram"], "m13": ["فيسبوك مصطنع", "Synthetic Facebook"], "m14": ["استخدم المرجع في ربط السلعة", "Use reference in product mapping"], "m15": ["معرّف تعليق وهمي ثابت لإعادة تجربة نفس الحدث", "Fixed fake comment ID to repeat the same test event"], "m16": ["اسم وهمي", "Fake name"], "m17": ["نص وهمي", "Fake text"], "m18": ["سجّل إشعار الاختبار وطبّق القواعد", "Record test notification and apply rules"]};
function localizeCommentConfigLabels(){
 const en=hdRoot.lang==='en';document.querySelectorAll('[data-cm-config-label]').forEach(el=>{const labels=CM_CONFIG_LABELS[el.dataset.cmConfigLabel];if(labels)el.textContent=labels[en?1:0];});
 const active=document.querySelector('[data-cm-map-active]');if(active)active.textContent=en?'Mapping active locally':'الربط فعّال محليًا';
 const state=document.querySelector('[data-cm-workflow-enabled]');if(state)state.textContent=en?'Prepare drafts using rules '+(commentWorkflowState?.enabled?'enabled locally':'paused'):'تجهيز المسودات بالقواعد '+(commentWorkflowState?.enabled?'شغّال محليًا':'متوقف');
 document.querySelectorAll('.commentRuleEditor').forEach(el=>{const r=commentWorkflowState?.rules[Number(el.dataset.ruleIndex)],pill=el.querySelector('[data-cm-rule-status]');if(r&&pill)pill.textContent=r.enabled?(en?'Enabled':'مفعّلة'):(en?'Paused':'متوقفة');});
 document.querySelectorAll('[data-cm-delay]').forEach(el=>{const n=Number(el.dataset.cmDelay);el.textContent=n===0?(en?'Immediately':'فورًا'):n+(en?' seconds':' ثانية');});
}

function cmText(ar,en){return hdRoot.lang==='en'?en:ar;}

;(function(){const AR=['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'],EN=['January','February','March','April','May','June','July','August','September','October','November','December'];
window.calSync=function(){const h=document.getElementById('calMonth'),m=document.getElementById('calMonthSel'),y=document.getElementById('calYearSel');if(!h||!m||!y)return;
const en=document.documentElement.lang==='en',names=en?EN:AR,cur=(h.value||new Date().toLocaleDateString('sv-SE',{timeZone:'Africa/Cairo'}).slice(0,7)).split('-');h.value=cur.join('-');
m.innerHTML=names.map((n,i)=>'<option value="'+String(i+1).padStart(2,'0')+'">'+n+'</option>').join('');
const y0=2020,ys=[];for(let v=y0;v<=2040;v++)ys.push('<option value="'+v+'">'+v+'</option>');y.innerHTML=ys.join('');m.value=cur[1];y.value=cur[0];};
const on=()=>{const h=document.getElementById('calMonth'),m=document.getElementById('calMonthSel'),y=document.getElementById('calYearSel');h.value=y.value+'-'+m.value;if(typeof loadContentCalendar==='function')loadContentCalendar();};
document.addEventListener('change',e=>{if(e.target&&(e.target.id==='calMonthSel'||e.target.id==='calYearSel'))on();});
document.addEventListener('DOMContentLoaded',()=>window.calSync());})();

;(function(){const AR=['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'],EN=['January','February','March','April','May','June','July','August','September','October','November','December'];
const desc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
function build(id){const el=document.getElementById(id);if(!el||el.dataset.arDate)return;el.dataset.arDate='1';const en=document.documentElement.lang==='en',N=en?EN:AR;
const wrap=document.createElement('span');wrap.className='arDate';
const d=document.createElement('select'),m=document.createElement('select'),y=document.createElement('select');
d.setAttribute('aria-label',en?'Day':'اليوم');m.setAttribute('aria-label',en?'Month':'الشهر');y.setAttribute('aria-label',en?'Year':'السنة');
d.innerHTML='<option value="">'+(en?'Day':'اليوم')+'</option>'+Array.from({length:31},(_,i)=>'<option value="'+String(i+1).padStart(2,'0')+'">'+(i+1)+'</option>').join('');
m.innerHTML='<option value="">'+(en?'Month':'الشهر')+'</option>'+N.map((n,i)=>'<option value="'+String(i+1).padStart(2,'0')+'">'+n+'</option>').join('');
let yo='<option value="">'+(en?'Year':'السنة')+'</option>';for(let v=2020;v<=2040;v++)yo+='<option value="'+v+'">'+v+'</option>';y.innerHTML=yo;
wrap.append(d,m,y);el.type='hidden';el.after(wrap);
let raw='';Object.defineProperty(el,'value',{configurable:true,get(){return raw;},set(v){raw=String(v||'');const p=raw.split('-');y.value=p[0]||'';m.value=p[1]||'';d.value=p[2]||'';}});
const upd=()=>{let nv='';if(y.value&&m.value&&d.value){const t=new Date(Date.UTC(+y.value,+m.value-1,+d.value));if(t.getUTCMonth()===+m.value-1)nv=y.value+'-'+m.value+'-'+d.value;}
raw=nv;el.dispatchEvent(new Event('input',{bubbles:true}));};
[d,m,y].forEach(s=>s.addEventListener('change',upd));}
function init(){build('usageFrom');build('usageTo');new MutationObserver(()=>{for(const id of ['usageFrom','usageTo']){const el=document.getElementById(id);if(!el||!el.dataset.arDate)continue;const keep=el.value;el.nextSibling&&el.nextSibling.classList&&el.nextSibling.classList.contains('arDate')&&el.nextSibling.remove();delete el.dataset.arDate;delete el.value;el.type='text';build(id);el.value=keep;}window.calSync&&window.calSync();}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();})();
