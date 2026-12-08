import{fixtureDatabaseDir}from'./fixture-database.mjs';
// اختبارات الـ API + المعاملات + التزامن + RLS على PostgreSQL حقيقي (مضمّن محليًا).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5443';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'admin@wakeel.app';
process.env.RATE_LIMIT_MAX = '1000'; // ملف اختبارات كثيف التسجيلات — حد المعدل مُختبر في ملف منفصل

const { bootDb } = await import('../src/db.mjs');
const { Repo, InsufficientBalance, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { TRIAL_GRANT } = await import('../src/config.mjs');
const pg = (await import('pg')).default;

let pools, server, base, repo;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email, businessName = 'متجر') =>
  (await (await post('/api/signup', { email, password: 'password123', businessName })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('التسجيل ينشئ مالكًا وبراندًا ورصيدًا تجريبيًا حسب الإعداد المبدئي', async () => {
  const s = await signup('a@x.com', 'متجر أ');
  assert.ok(s.token && s.tenantId);
  const bal = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal.balance, TRIAL_GRANT.points);
  assert.equal(TRIAL_GRANT.status, 'provisional'); // قيمة مبدئية وليست قرار منتج نهائي
});

test('كلمة سر ضعيفة 400 ودخول غلط 401', async () => {
  assert.equal((await post('/api/signup', { email: 'w@x.com', password: 'short', businessName: 'و' })).status, 400);
  assert.equal((await post('/api/login', { email: 'a@x.com', password: 'nope-nope' })).status, 401);
});

test('عدم التكرار: نفس المفتاح مرتين = خصم واحد (متسلسل ومتوازٍ) — على طبقة الدفتر مباشرة', async () => {
  const s = await signup('b@x.com');
  const u = await repo.userByToken(s.token);
  u.sigTenant = s.tenantId; u.tenantSig = await repo.issueTenantContext(s.token, s.tenantId); u._sessionHash = tokenHash(s.token);
  const d1 = await repo.deduct(u, s.tenantId, { actionKey: 'caption', idempotencyKey: 'k1' });
  assert.equal(d1.balance, TRIAL_GRANT.points - 0.2);
  const d2 = await repo.deduct(u, s.tenantId, { actionKey: 'caption', idempotencyKey: 'k1' });
  assert.equal(d2.balance, TRIAL_GRANT.points - 0.2);
  assert.equal(d2.duplicate, true);
  // عشر طلبات متوازية بنفس المفتاح: خصم واحد فقط
  await Promise.all(Array.from({ length: 10 }, () => repo.deduct(u, s.tenantId, { actionKey: 'caption', idempotencyKey: 'k1' })));
  const bal = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal.balance, TRIAL_GRANT.points - 0.2);
  // بادئة sys: محجوزة للنظام — لا يزرع عميل مفتاح استرداد
  const sysd = await repo.deduct(u, s.tenantId, { actionKey: 'caption', idempotencyKey: 'sys:refund:evil' });
  assert.equal(sysd.error, 400);
});

test('التزامن: 30 خصم ستوديو (12ن) على رصيد 20 — نجاح واحد فقط ولا رصيد سالب أبدًا', async () => {
  const s = await signup('c@x.com');
  const u = await repo.userByToken(s.token);
  u.sigTenant = s.tenantId; u.tenantSig = await repo.issueTenantContext(s.token, s.tenantId); u._sessionHash = tokenHash(s.token);
  const safe = (k) => repo.deduct(u, s.tenantId, { actionKey: 'studio-stage', idempotencyKey: k }).catch((e) =>
    e instanceof InsufficientBalance ? { error: 402 } : Promise.reject(e));
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => safe('par-' + i)));
  const ok = results.filter((r) => r.balance !== undefined).length;
  const denied = results.filter((r) => r.error === 402).length;
  assert.equal(ok, 1);
  assert.equal(denied, 29);
  const bal = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal.balance, TRIAL_GRANT.points - 12);
});

test('عزل الـ API: مستأجر آخر يأخذ 404 على الرصيد والخصم', async () => {
  const a = await signup('d@x.com');
  const b = await signup('e@x.com');
  assert.equal((await get(`/api/tenants/${a.tenantId}/credits/balance`, b.token)).status, 404);
  assert.equal((await post(`/api/tenants/${a.tenantId}/credits/deduct`, { actionKey: 'caption', idempotencyKey: 'x' }, b.token)).status, 404);
});

test('RLS في قاعدة البيانات نفسها: استعلام مباشر بسياق مستأجر لا يرى دفعات مستأجر آخر', async () => {
  // هذا اختبار سياسات RLS الحقيقية على دور wakeel_app غير المميز — منفصل عن فحص الـ API أعلاه
  const a = await signup('f@x.com');
  const b = await signup('g@x.com');
  const client = await pools.appPool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.tenant_id', $1, true), set_config('app.is_platform', 'off', true)`, [a.tenantId]);
    const visible = await client.query('select id from credit_batches');
    const ids = visible.rows.map((r) => r.id);
    const bBatches = await pools.adminPool.query('select id from credit_batches where tenant_id = $1', [b.tenantId]);
    assert.ok(bBatches.rowCount > 0, 'للمستأجر ب دفعات فعلًا');
    for (const row of bBatches.rows) assert.ok(!ids.includes(row.id), 'دفعة المستأجر ب غير مرئية بسياق أ');
    await client.query('rollback');
  } finally { client.release(); }
});

test('الأدوار: المالك يضيف عضوًا بأقسام، والعضو يقرأ ولا يضيف (403)', async () => {
  const owner = await signup('h@x.com', 'براند المالك');
  const member = await signup('i@x.com', 'براند العضو');
  const add = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'i@x.com', sections: ['inbox', 'orders', 'billing'] }, owner.token);
  assert.equal(add.status, 201);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/credits/balance`, member.token)).status, 200);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/members`, { email: 'z@x.com', sections: [] }, member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/members`, { email: 'i@x.com', sections: [] }, owner.token)).status, 404);
});

test('سير مراجعة مالك المنصة: طلب → مراجعة → اعتماد ذرّي → رصيد مضاف مرة واحدة', async () => {
  const s = await signup('j@x.com');
  // إيميل المشغّل محجوز من التسجيل العام — الحساب يُنشأ ويُمنح عبر قناة التوفير فقط
  assert.equal((await post('/api/signup', { email: 'admin@wakeel.app', password: 'password123', businessName: 'ادعاء' })).status, 403);
  const { randomBytes: rb } = await import('node:crypto');
  const adminId = 'usr_' + rb(9).toString('hex');
  await pools.adminPool.query("insert into users (id, email, password_hash, is_platform_admin) values ($1,$2,crypt('admin-pass-123', gen_salt('bf')),true)",
    [adminId, 'admin@wakeel.app']);
  const admin = await (await post('/api/login', { email: 'admin@wakeel.app', password: 'admin-pass-123' })).json();
  const me = await (await get('/api/me', admin.token)).json();
  assert.equal(me.isPlatformAdmin, true);

  const t = await (await post(`/api/tenants/${s.tenantId}/credits/topups`, { points: 500, note: 'إنستا باي' }, s.token)).json();
  assert.equal(t.topup.status, 'pending_review');

  // مالك المنصة يرى المعلق، وغيره ممنوع
  assert.equal((await get('/api/platform/topups', s.token)).status, 403);
  const pending = await (await get('/api/platform/topups', admin.token)).json();
  assert.ok(pending.topups.some((x) => x.id === t.topup.id));

  // اعتمادان متوازيان: واحد يمر والثاني 409 — الرصيد يزيد مرة واحدة فقط
  const [r1, r2] = await Promise.all([
    post(`/api/platform/topups/${t.topup.id}/approve`, {}, admin.token),
    post(`/api/platform/topups/${t.topup.id}/approve`, {}, admin.token),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  const bal = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal.balance, TRIAL_GRANT.points + 500);

  // الرفض لا يضيف رصيدًا
  const t2 = await (await post(`/api/tenants/${s.tenantId}/credits/topups`, { points: 1000 }, s.token)).json();
  assert.equal((await post(`/api/platform/topups/${t2.topup.id}/reject`, {}, admin.token)).status, 200);
  const bal2 = await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(bal2.balance, TRIAL_GRANT.points + 500);
});

test('إعادة تشغيل الكابشن تسترجع النتيجة المعمّرة — لا توليد مضاعف', async () => {
  const s = await signup('replay@x.com');
  const body = { productTitle: 'حقيبة جلد', price: 450, idempotencyKey: 'cap-replay' };
  const c1 = await (await post(`/api/tenants/${s.tenantId}/ai/caption`, body, s.token)).json();
  assert.ok(c1.caption);
  const c2 = await (await post(`/api/tenants/${s.tenantId}/ai/caption`, body, s.token)).json();
  assert.equal(c2.replayed, true, 'إعادة التشغيل تعيد النتيجة المخزنة');
  assert.deepEqual(c2.caption, c1.caption, 'نفس الناتج حرفيًا');
  const bal = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  assert.equal(bal, TRIAL_GRANT.points - 0.2, 'خصم واحد فقط عبر الإعادة');
});

test('تدفق التوفير: كلمة مؤقتة تُجبر على التغيير، والقديمة تموت بعده', async () => {
  const { randomBytes: rb } = await import('node:crypto');
  await pools.adminPool.query(
    "insert into users (id, email, password_hash, is_platform_admin, must_change_password) values ($1,$2,crypt('temp-pass-123', gen_salt('bf')),true,true)",
    ['usr_' + rb(9).toString('hex'), 'op@wakeel.app']);
  const login = await (await post('/api/login', { email: 'op@wakeel.app', password: 'temp-pass-123' })).json();
  assert.equal(login.mustChangePassword, true, 'الدخول يعلن وجوب التغيير');
  assert.equal((await get('/api/platform/topups', login.token)).status, 403, 'كل المسارات محجوبة قبل التغيير');
  assert.equal((await post('/api/account/password', { currentPassword: 'wrong', newPassword: 'new-pass-456' }, login.token)).status, 401, 'الحالية الخاطئة مرفوضة');
  assert.equal((await post('/api/account/password', { currentPassword: 'temp-pass-123', newPassword: 'short' }, login.token)).status, 400, 'القصيرة مرفوضة');
  const ch = await (await post('/api/account/password', { currentPassword: 'temp-pass-123', newPassword: 'new-pass-456' }, login.token)).json();
  assert.ok(ch.token, 'جلسة جديدة بعد التغيير');
  assert.equal((await get('/api/platform/topups', login.token)).status, 401, 'الجلسة القديمة ماتت');
  const ok = await get('/api/platform/topups', ch.token);
  assert.equal(ok.status, 200, 'المشغّل يعمل بالجلسة الجديدة');
  assert.equal((await post('/api/login', { email: 'op@wakeel.app', password: 'temp-pass-123' })).status, 401, 'الكلمة المؤقتة ماتت');
});
