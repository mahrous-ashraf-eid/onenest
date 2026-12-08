import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 135 (P6): كشف الاستخدام من دفتر الرصيد + قراءة المشغّل. كلها قراءات
// مشتقة محلية: الكشف لصاحب قسم الفوترة بجلسة موقعة داخل مستأجره فقط، وقوائم
// المشغّل بدور wakeel_platform بلا محتوى تجاري — لا مال حقيقي ولا تغيير حالة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5537';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, app, appPort, n = 0;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 10000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appPort = app.address().port;
});
after(async () => { await new Promise((r) => app.close(r)); await pools.stop(); });

async function ownerUser(prefix = 'org') {
  const s = await repo.signup({ email: `${prefix}${++n}@x.test`, password: 'test-only-password', businessName: `نشاط ${n}` });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  return { s, user };
}
const get = async (path, token) => {
  const res = await fetch(`http://127.0.0.1:${appPort}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test('كشف الاستخدام يجمع الخصومات حسب الإجراء واليوم مع الدفعات والرصيد', async () => {
  const { s, user } = await ownerUser();
  const c1 = await repo.generateCaption(user, s.tenantId, { productTitle: 'منتج أ', price: 10, idempotencyKey: 'cap-r135-1' });
  assert.ok(!c1.error, JSON.stringify(c1));
  const c2 = await repo.generateCaption(user, s.tenantId, { productTitle: 'منتج ب', price: 20, idempotencyKey: 'cap-r135-2' });
  assert.ok(!c2.error, JSON.stringify(c2));
  const out = await repo.usageStatement(user, s.tenantId, {});
  assert.ok(!out.error, JSON.stringify(out));
  const st = out.statement;
  assert.equal(Number(st.totalPoints), 0.4);
  const cap = st.byAction.find((a) => a.actionKey === 'caption');
  assert.equal(cap.count, 2);
  assert.equal(Number(cap.points), 0.4);
  assert.ok(st.byDay.length >= 1);
  assert.ok(st.batches.some((b) => b.kind === 'trial'), 'دفعة التجربة ظاهرة');
  assert.ok(Number(st.balance) > 0);
});

test('النافذة الزمنية المعكوسة تُرفض، والافتراضية 30 يومًا', async () => {
  const { s, user } = await ownerUser();
  const bad = await repo.usageStatement(user, s.tenantId, { from: '2026-11-20T00:00:00Z', to: '2026-11-19T00:00:00Z' });
  assert.equal(bad.error, 400);
  const ok = await repo.usageStatement(user, s.tenantId, {});
  // فارق مطلق ≈ 30 يومًا بسماح ساعة: طرح interval بتقويم Postgres فوق تحول DST
  // يعطي 30 يومًا ± ساعة بالمطلق — لا تُثبَّت مللي ثانية حرفية أبدًا.
  const spanMs = new Date(ok.statement.to) - new Date(ok.statement.from);
  assert.ok(Math.abs(spanMs - 30 * 24 * 3600 * 1000) <= 3600 * 1000, `span=${spanMs}`);
});

test('عزل المستأجرين في الكشف وقسم الفوترة مطلوب', async () => {
  const a = await ownerUser();
  await repo.generateCaption(a.user, a.s.tenantId, { productTitle: 'خاص بأ', price: 1, idempotencyKey: 'cap-r135-iso' });
  const b = await ownerUser();
  const stB = (await repo.usageStatement(b.user, b.s.tenantId, {})).statement;
  assert.equal(Number(stB.totalPoints), 0, 'مستأجر آخر لا يرى خصومات غيره');
  // عضو بلا قسم فوترة: دعوة عضو بأقسام فارغة ثم طلب الكشف
  const memberSignup = await repo.signup({ email: `member${n}@x.test`, password: 'test-only-password', businessName: 'عضو' });
  const member = await repo.userByToken(memberSignup.token);
  member._sessionHash = tokenHash(memberSignup.token); member.sigTenant = a.s.tenantId;
  member.tenantSig = await repo.issueTenantContext(memberSignup.token, a.s.tenantId);
  await repo.inviteMember(a.user, a.s.tenantId, { email: `member${n}@x.test`, sections: ['inbox'] });
  member.tenantSig = await repo.issueTenantContext(memberSignup.token, a.s.tenantId);
  const denied = await repo.usageStatement(member, a.s.tenantId, {});
  assert.equal(denied.error, 403);
});

test('قائمة المستأجرين للمشغّل: غير المشغّل 403، والمشغّل يرى ملخصات بلا محتوى تجاري', async () => {
  const a = await ownerUser();
  await repo.requestTopup(a.user, a.s.tenantId, { points: 500, note: 'تجربة' });
  const op = await ownerUser('op');
  await pools.adminPool.query('update users set is_platform_admin = true where id = $1', [op.user.id]);
  op.user.is_platform_admin = true;
  const denied = await repo.platformListTenants(a.user);
  assert.equal(denied.error, 403);
  const list = await repo.platformListTenants(op.user);
  assert.ok(!list.error, JSON.stringify(list));
  const row = list.tenants.find((t) => t.id === a.s.tenantId);
  assert.ok(row, 'المستأجر ظاهر');
  assert.equal(row.pendingTopups, 1);
  assert.ok(Number(row.balance) > 0);
  assert.equal(row.products, undefined, 'لا حقول محتوى تجاري');
  // عبر HTTP أيضًا
  const http = await get('/api/platform/tenants', op.s.token);
  assert.equal(http.status, 200);
});

test('تفصيل مستأجر للمشغّل: دفاتر فقط، ومستأجر مجهول 404', async () => {
  const a = await ownerUser();
  await repo.generateCaption(a.user, a.s.tenantId, { productTitle: 'منتج', price: 5, idempotencyKey: 'cap-r135-det' });
  const top = await repo.requestTopup(a.user, a.s.tenantId, { points: 1000, note: 'شحنة' });
  assert.ok(!top.error, JSON.stringify(top));
  const op = await ownerUser('op');
  await pools.adminPool.query('update users set is_platform_admin = true where id = $1', [op.user.id]);
  op.user.is_platform_admin = true;
  const denied = await repo.platformTenantDetail(a.user, a.s.tenantId);
  assert.equal(denied.error, 403);
  const det = await repo.platformTenantDetail(op.user, a.s.tenantId);
  assert.ok(!det.error, JSON.stringify(det));
  const d = det.detail;
  assert.equal(d.tenant.id, a.s.tenantId);
  assert.ok(d.recentLedger.some((l) => l.actionKey === 'caption'));
  assert.equal(d.topups.length, 1);
  assert.equal(d.topups[0].status, 'pending_review');
  assert.equal(d.openBookingHolds, 0);
  const missing = await repo.platformTenantDetail(op.user, 'ten_nope');
  assert.equal(missing.error, 404);
});

test('كشف الاستخدام عبر HTTP بجلسة صاحب النشاط', async () => {
  const { s } = await ownerUser();
  const res = await get(`/api/tenants/${s.tenantId}/usage-statement`, s.token);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.statement);
  assert.ok(Array.isArray(res.body.statement.byAction));
});
