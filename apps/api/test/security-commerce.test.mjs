import{fixtureDatabaseDir}from'./fixture-database.mjs';
// اختبارات الأمان الإضافية (جلسات، تحديد معدل، صلاحية المشغّل) + شريحة التجارة + تجريد المزود.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5444';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'admin@wakeel.app';

const { bootDb, migrate } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { TRIAL_GRANT } = await import('../src/config.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email, businessName = 'متجر') =>
  (await (await post('/api/signup', { email, password: 'password123', businessName })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 }); // حد مرتفع للخادم الرئيسي — حد المعدل يُختبر بخادم مستقل
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('الترحيلات: إعادة التشغيل لا تعيد التطبيق ولا تهدم البيانات', async () => {
  const first = await pools.adminPool.query('select count(*)::int c from _migrations');
  assert.ok(first.rows[0].c >= 3, 'ثلاث ترحيلات على الأقل مطبقة');
  const again = await migrate(pools.adminPool);
  assert.deepEqual(again, [], 'لا ترحيل جديد في الجولة الثانية');
  const s = await signup('mig@x.com');
  const bal = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal.balance, TRIAL_GRANT.points);
});

test('الجلسات: الخروج يلغي التوكن فورًا، والمنتهي مرفوض', async () => {
  const s = await signup('sess@x.com');
  assert.equal((await get('/api/me', s.token)).status, 200);
  await post('/api/logout', {}, s.token);
  assert.equal((await get('/api/me', s.token)).status, 401, 'التوكن الملغى مرفوض');
  // محاكاة انتهاء الصلاحية مباشرة في القاعدة
  const s2 = await signup('sess2@x.com');
  const { createHash } = await import('node:crypto');
  await pools.adminPool.query("update sessions set expires_at = now() - interval '1 hour' where token = $1", [createHash('sha256').update(s2.token).digest('hex')]);
  assert.equal((await get('/api/me', s2.token)).status, 401, 'التوكن المنتهي مرفوض');
});

test('تحديد المعدل: 11 محاولة دخول متتالية → الأخيرة 429', async () => {
  const rl = createApp(new Repo(pools), { rateLimitMax: 10 }); // خادم مستقل بالحد الافتراضي
  await new Promise((r) => rl.listen(0, r));
  const rlBase = `http://127.0.0.1:${rl.address().port}`;
  let last;
  for (let i = 0; i < 11; i++)
    last = await fetch(rlBase + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify({ email: 'nobody@x.com', password: 'wrong-password' }) });
  assert.equal(last.status, 429);
  rl.closeAllConnections?.(); rl.close();
});

test('دور المشغّل متميز: مالك براند لا يرى ولا يعتمد شحنات ولا يعدّد مستأجرين', async () => {
  const merchant = await signup('merchant@x.com', 'براند التاجر');
  assert.equal((await get('/api/platform/topups', merchant.token)).status, 403, 'مالك البراند ممنوع من قائمة المراجعة');
  assert.equal((await post('/api/platform/topups/top_fake/approve', {}, merchant.token)).status, 403, 'مالك البراند ممنوع من الاعتماد');
  const other = await signup('other@x.com', 'براند آخر');
  const mine = await (await get('/api/tenants', merchant.token)).json();
  assert.equal(mine.tenants.length, 1, 'التاجر يرى برنده فقط');
  assert.equal(mine.tenants[0].id, merchant.tenantId);
  assert.ok(!mine.tenants.some((t) => t.id === other.tenantId), 'لا تعداد لمستأجرين آخرين');
  // صفحة المشغّل نفسها ترفض التاجر على مستوى API (الواجهة تعتمد على /api/me)
  const me = await (await get('/api/me', merchant.token)).json();
  assert.equal(me.isPlatformAdmin, false);
});

test('لا استيلاء على حساب مشغّل: إيميل القائمة محجوز من التسجيل العام بأي حالة', async () => {
  assert.equal((await post('/api/signup', { email: 'ADMIN@WAKEEL.APP', password: 'password123', businessName: 'محاولة' })).status, 403);
  assert.equal((await post('/api/signup', { email: 'admin@wakeel.app', password: 'password123', businessName: 'محاولة' })).status, 403);
  assert.equal((await post('/api/login', { email: 'admin@wakeel.app', password: 'password123' })).status, 401, 'لا حساب أصلاً');
});

test('توحيد حالة الإيميل: دخول بحالة مختلفة ينجح والتكرار يُرفض بردّ موحّد', async () => {
  await signup('Case@X.com');
  const login = await post('/api/login', { email: 'case@x.COM', password: 'password123' });
  assert.equal(login.status, 200);
  assert.equal((await post('/api/signup', { email: 'CASE@x.com', password: 'password123', businessName: 'مكرر' })).status, 400);
});

test('لا ترقية ذاتية: العضو المدعو يبقى member ولا يصل لمسارات المشغّل', async () => {
  const owner = await signup('own@x.com', 'براند المالك');
  const member = await signup('mem@x.com', 'براند العضو');
  // حتى لو مرّر المُضيف role مالكًا، المنطق يثبّت member
  const add = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'mem@x.com', sections: ['orders'], role: 'owner' }, owner.token);
  assert.equal(add.status, 201);
  const mine = await (await get('/api/tenants', member.token)).json();
  const mem = mine.tenants.find((t) => t.id === owner.tenantId);
  assert.equal(mem.role, 'member', 'العضو المدعو لا يصير مالكًا');
  assert.equal((await get('/api/platform/topups', member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/members`, { email: 'z@x.com', sections: [] }, member.token)).status, 403);
});

test('الأقسام مفروضة على المسارات الفعلية: عضو بقسم الأوردرات فقط', async () => {
  const owner = await signup('own2@x.com', 'براند الأقسام');
  const member = await signup('mem2@x.com', 'براند آخر');
  await post(`/api/tenants/${owner.tenantId}/members`, { email: 'mem2@x.com', sections: ['orders'] }, owner.token);
  // orders مسموح
  assert.equal((await get(`/api/tenants/${owner.tenantId}/orders`, member.token)).status, 200);
  // products / billing / assistant ممنوعة بعضوية ناقصة القسم
  assert.equal((await get(`/api/tenants/${owner.tenantId}/products`, member.token)).status, 403);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/credits/balance`, member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/ai/caption`, { productTitle: 'x', idempotencyKey: 's1' }, member.token)).status, 403);
  // المالك نفسه يمر على الكل
  assert.equal((await get(`/api/tenants/${owner.tenantId}/products`, owner.token)).status, 200);
});

test('شريحة التجارة: منتج → أوردر COD → تحديث حالة، والعزل يمنع التسريب', async () => {
  const a = await signup('shop-a@x.com');
  const b = await signup('shop-b@x.com');
  const p = await (await post(`/api/tenants/${a.tenantId}/products`, { title: 'تيشيرت قطن', price: 350, stock: 10 }, a.token)).json();
  assert.equal(p.product.status, 'active');
  const o = await (await post(`/api/tenants/${a.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'أحمد', phone: '01000000000', governorate: 'الغربية', addressDetails: 'عنوان تجريبي' }, a.token)).json();
  assert.equal(o.order.status, 'summary');
  await post(`/api/tenants/${a.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, a.token);
  const upd = await (await post(`/api/tenants/${a.tenantId}/orders/${o.order.id}/status`, { status: 'shipped' }, a.token)).json();
  assert.equal(upd.order.status, 'shipped');
  assert.equal((await post(`/api/tenants/${a.tenantId}/orders/${o.order.id}/status`, { status: ' nonsense ' }, a.token)).status, 400);
  // العزل: ب لا يرى منتجات ولا أوردرات أ عبر الـ API
  assert.equal((await get(`/api/tenants/${a.tenantId}/products`, b.token)).status, 404);
  assert.equal((await get(`/api/tenants/${a.tenantId}/orders`, b.token)).status, 404);
  // وعبر RLS مباشرة
  const client = await pools.appPool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('app.tenant_id', $1, true)", [b.tenantId]);
    const vis = await client.query('select id from products');
    assert.ok(!vis.rows.some((r) => r.id === p.product.id), 'منتج أ غير مرئي بسياق ب في قاعدة البيانات');
    await client.query('rollback');
  } finally { client.release(); }
});

test('تجريد المزود: الكابشن يخصم عبر الدفتر ويُوسم صراحة كـ mock', async () => {
  const s = await signup('ai@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'تيشيرت قطن', price: 350, idempotencyKey: 'cap-1' }, s.token);
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.caption.mock, true, 'موسوم كمحاكاة صريحة');
  assert.equal(out.balance, TRIAL_GRANT.points - 0.2, 'الخصم عبر جدول الأسعار');
  // نفس مفتاح عدم التكرار لا يخصم مرتين
  const r2 = await (await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'تيشيرت قطن', price: 350, idempotencyKey: 'cap-1' }, s.token)).json();
  assert.equal(r2.balance, TRIAL_GRANT.points - 0.2);
});

test('مفاتيح خارجية مركبة: ربط عابر للمستأجرين مرفوض على مستوى القاعدة', async () => {
  const a = await signup('fk-a@x.com');
  const b = await signup('fk-b@x.com');
  const p = await (await post(`/api/tenants/${a.tenantId}/products`, { title: 'م', price: 100, stock: 5 }, a.token)).json();
  // إدراج مباشر: أوردر بمستأجر ب لكن منتج أ — يجب أن يكسر FK المركب
  await assert.rejects(
    pools.adminPool.query(
      "insert into orders (id, tenant_id, product_id, qty, customer_name, phone, governorate, status, unit_price, shipping, total) values ('ord_xs1', $1, $2, 1, 'x', '01012345678', 'القاهرة', 'summary', 100, 60, 160)",
      [b.tenantId, p.product.id]),
    e=>e.code==='23503', 'SQLSTATE23503 يثبت رفض ربط المنتج العابر للمستأجرين');
  // محادثة أ لا تقبل رسالة عبر مستخدم ب حتى لو عرف المعرف
  const conv = await (await post(`/api/tenants/${a.tenantId}/inbox/simulate`, { customerName: 'عميل', body: 'مرحبا', eventId: 'ev-fk1' }, a.token)).json();
  const cross = await post(`/api/tenants/${b.tenantId}/inbox/simulate`, { conversationId: conv.conversationId, body: 'تطفل', eventId: 'ev-fk2' }, b.token);
  assert.equal(cross.status, 404, 'معرف محادثة مستأجر آخر يعامل كغير موجود');
});

test('تحقق المنتج: سعر نصي/غير منتهٍ/ضخم ومخزون كسري مرفوضة', async () => {
  const s = await signup('pv@x.com');
  const mk = (body) => post(`/api/tenants/${s.tenantId}/products`, body, s.token);
  assert.equal((await mk({ title: 'م', price: '100', stock: 5 })).status, 400, 'سعر نصي');
  assert.equal((await mk({ title: 'م', price: NaN, stock: 5 })).status, 400, 'سعر NaN');
  assert.equal((await mk({ title: 'م', price: 1e12, stock: 5 })).status, 400, 'سعر فائض');
  assert.equal((await mk({ title: 'م', price: 100, stock: 1.5 })).status, 400, 'مخزون كسري');
  assert.equal((await mk({ title: 'x'.repeat(300), price: 100, stock: 5 })).status, 400, 'عنوان طويل');
  assert.equal((await mk({ title: 'م', price: 100, stock: 5 })).status, 201, 'صالح يمر');
});

test('جسم JSON معطوب 400 وجسم ضخم 413 — لا 500', async () => {
  const bad = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{broken' });
  assert.equal(bad.status, 400);
  const big = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"' + 'x'.repeat(120 * 1024) + '"}' });
  assert.equal(big.status, 413);
});
