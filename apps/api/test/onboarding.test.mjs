import{fixtureDatabaseDir}from'./fixture-database.mjs';
// تهيئة التاجر (060): خطوات مشتقة من البيانات لا تقبل تأشيرًا، تأكيدان صريحان مسجلان،
// إخفاء لا يمحو التقدم، عزل المستأجرين، وصلاحيات الأقسام (قراءة لأي عضو، تأكيد لقسم الإعدادات).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5485';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'admin@wakeel.app';
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const put = (path, body, token) => call(path, { method: 'PUT', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const obState = async (t, token) => (await (await get(`/api/tenants/${t}/onboarding`, token)).json());
const stepOf = (st, key) => st.steps.find((s) => s.key === key);

test('متجر جديد: 7 خطوات كلها غير منجزة، لا إكمال ولا إخفاء، والمشتقات موسومة', async () => {
  const s = await signup('ob1@x.com');
  const st = await obState(s.tenantId, s.token);
  assert.equal(st.total, 7);
  assert.equal(st.doneCount, 0);
  assert.equal(st.complete, false);
  assert.equal(st.dismissed, false);
  assert.equal(st.steps.filter((x) => x.kind === 'derived').length, 5, 'خمس خطوات مشتقة');
  assert.equal(st.steps.filter((x) => x.kind === 'confirm').length, 2, 'وتأكيدان صريحان');
});

test('الخطوات المشتقة تتقدم بالفعل لا بالتأشير: منتج، حد تنبيه، موجّه، بيانات تحويل، قناة', async () => {
  const s = await signup('ob2@x.com');
  const T = `/api/tenants/${s.tenantId}`;
  let st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'first_product').done, false);

  const prod = await (await post(T + '/products', { title: 'تيشيرت', price: 100, stock: 10 }, s.token)).json();
  st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'first_product').done, true, 'المنتج يُنجز الخطوة فورًا');
  assert.equal(stepOf(st, 'stock_alert').done, false);

  await put(`${T}/products/${prod.product.id}`, { lowStockThreshold: 3 }, s.token);
  st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'stock_alert').done, true, 'حد التنبيه يُنجز خطوته');

  await put(T + '/prompts', { merchantInstruction: 'ردود ودية مختصرة للاختبار' }, s.token);
  st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'nabih_prompt').done, true);

  assert.equal((await put(T + '/payment-instructions', { vodafoneCashNumber: '01012345678' }, s.token)).status, 200);
  st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'payment_instructions').done, true, 'بيانات التحويل عبر الدالة المحددة');

  await post(T + '/channels', { name: 'ويبهوك تجريبي' }, s.token);
  st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'channel_link').done, true);
  assert.equal(st.complete, false, 'يبقى التأكيدان الصريحان');
});

test('التأكيدان الصريحان يُكملان التهيئة، والتراجع يعيد فتحها', async () => {
  const s = await signup('ob3@x.com');
  const T = `/api/tenants/${s.tenantId}`;
  await post(T + '/products', { title: 'تيشيرت', price: 100, stock: 10 }, s.token);
  const prod = await (await get(T + '/products', s.token)).json();
  await put(`${T}/products/${prod.products[0].id}`, { lowStockThreshold: 3 }, s.token);
  await put(T + '/prompts', { merchantInstruction: 'ردود ودية مختصرة للاختبار' }, s.token);
  await put(T + '/payment-instructions', { vodafoneCashNumber: '01012345678' }, s.token);
  await post(T + '/channels', { name: 'ويبهوك' }, s.token);

  const r1 = await put(T + '/onboarding', { step: 'store_profile', done: true }, s.token);
  assert.equal(r1.status, 200);
  let st = await r1.json();
  assert.equal(stepOf(st, 'store_profile').done, true);
  assert.equal(st.complete, false, 'تأكيد واحد لا يكفي');

  const r2 = await put(T + '/onboarding', { step: 'quotes_boundary', done: true }, s.token);
  st = await r2.json();
  assert.equal(st.complete, true, 'كل الخطوات منجزة');
  assert.equal(st.doneCount, 7);

  const r3 = await put(T + '/onboarding', { step: 'store_profile', done: false }, s.token);
  st = await r3.json();
  assert.equal(st.complete, false, 'التراجع عن تأكيد يعيد فتح التهيئة');
  assert.equal(stepOf(st, 'store_profile').done, false);
});

test('لا تأشير على المشتقات ولا خطوات مجهولة: 400', async () => {
  const s = await signup('ob4@x.com');
  const T = `/api/tenants/${s.tenantId}`;
  assert.equal((await put(T + '/onboarding', { step: 'first_product', done: true }, s.token)).status, 400, 'مشتقة لا تقبل تأشيرًا');
  assert.equal((await put(T + '/onboarding', { step: 'nonsense', done: true }, s.token)).status, 400, 'مجهولة 400');
  assert.equal((await put(T + '/onboarding', { step: 'store_profile' }, s.token)).status, 400, 'بلا قيمة منطقية 400');
  // ولا التأشير يزوّر الواقع: المشتقة تظل غير منجزة
  const st = await obState(s.tenantId, s.token);
  assert.equal(stepOf(st, 'first_product').done, false);
});

test('العزل والأقسام: غير العضو 404، بلا دخول 401، العضو يقرأ والتأكيد لقسم الإعدادات', async () => {
  const owner = await signup('ob5@x.com');
  const other = await signup('ob6@x.com');
  const T = `/api/tenants/${owner.tenantId}`;
  assert.equal((await get(T + '/onboarding', other.token)).status, 404, 'غير العضو 404');
  assert.equal((await get(T + '/onboarding')).status, 401);

  const mInbox = await signup('ob7@x.com');
  const mSet = await signup('ob8@x.com');
  await post(T + '/members', { email: 'ob7@x.com', sections: ['inbox'] }, owner.token);
  await post(T + '/members', { email: 'ob8@x.com', sections: ['settings'] }, owner.token);
  assert.equal((await get(T + '/onboarding', mInbox.token)).status, 200, 'أي عضو يقرأ التقدم');
  assert.equal((await obState(owner.tenantId, mInbox.token)).canManage, false);
  assert.equal((await post(T + '/onboarding/dismiss', {}, mInbox.token)).status, 403, 'الإخفاء مشترك ويتطلب الإعدادات');
  assert.equal((await obState(owner.tenantId, owner.token)).dismissed, false, 'العضو غير المخول لم يخف اللافتة');
  assert.equal((await obState(owner.tenantId, mSet.token)).canManage, true);
  assert.equal((await put(T + '/onboarding', { step: 'store_profile', done: true }, mInbox.token)).status, 403, 'التأكيد لقسم الإعدادات');
  assert.equal((await put(T + '/onboarding', { step: 'store_profile', done: true }, mSet.token)).status, 200, 'عضو الإعدادات يؤكد');
});

test('الإخفاء لا يمحو التقدم وهو معدوم التأثير عند التكرار', async () => {
  const s = await signup('ob9@x.com');
  const T = `/api/tenants/${s.tenantId}`;
  await put(T + '/onboarding', { step: 'store_profile', done: true }, s.token);
  assert.equal((await post(T + '/onboarding/dismiss', {}, s.token)).status, 200);
  let st = await obState(s.tenantId, s.token);
  assert.equal(st.dismissed, true);
  assert.equal(st.doneCount, 1, 'التقدم محفوظ بعد الإخفاء');
  assert.equal(stepOf(st, 'store_profile').done, true);
  const first = st;
  await post(T + '/onboarding/dismiss', {}, s.token);
  st = await obState(s.tenantId, s.token);
  assert.equal(st.dismissed, true);
  assert.equal(st.doneCount, first.doneCount, 'تكرار الإخفاء لا يغيّر شيئًا');
  // الإخفاء ليس إكمالًا: التهيئة تظل مفتوحة
  assert.equal(st.complete, false);
});

test('clearing configured payment content reverses progress, an empty row is not setup', async () => {
  const s = await signup('ob-clear@x.test');
  const T = `/api/tenants/${s.tenantId}`;
  const isDone = async () => stepOf(await obState(s.tenantId, s.token), 'payment_instructions').done;
  assert.equal(await isDone(), false);
  for (const configured of [{ vodafoneCashNumber: '01012345678' }, { instapayAddress: 'shop@instapay' }, { cashNote: 'Cash on delivery' }]) {
    assert.equal((await put(T + '/payment-instructions', configured, s.token)).status, 200);
    assert.equal(await isDone(), true);
    assert.equal((await put(T + '/payment-instructions', { vodafoneCashNumber: null, instapayAddress: null, cashNote: null }, s.token)).status, 200);
    assert.equal(await isDone(), false);
  }
  assert.equal((await put(T + '/payment-instructions', { instapayAddress: '   ', cashNote: '   ' }, s.token)).status, 200);
  assert.equal(await isDone(), false, 'whitespace is not configured content');
  const row = await pools.adminPool.query('select tenant_id from tenant_payment_instructions where tenant_id=$1', [s.tenantId]);
  assert.equal(row.rowCount, 1, 'the cleared row still exists');
});
