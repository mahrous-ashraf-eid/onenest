import{fixtureDatabaseDir}from'./fixture-database.mjs';
// مخطط المحتوى الأسبوعي: توليد mock موسوم، موافقة مرتبطة بالنص، جدولة محلية بتوقيت القاهرة،
// عدم تكرار مرتبط بالحمولة ومحتفظ بالنتيجة، صلاحيات، وفشل مزود مع استرداد.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5447';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());
// سبت 28 نوفمبر 2026 (مستقبل — الجدولة ترفض المواعيد الماضية)
const WEEK = (()=>{const d=new Date();d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7));return d.toISOString().slice(0,10);})();

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const mkShop = async (email) => {
  const s = await signup(email);
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي', price: 500, stock: 10 }, s.token);
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'كاب', price: 200, stock: 5 }, s.token);
  return s;
};

test('توليد خطة: 7 أيام mock موسومة بمنتجات حقيقية، خصم مشتق موثق، بداية أسبوع سبت فقط', async () => {
  const s = await mkShop('plan1@x.com');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: '2026-11-29', idempotencyKey: 'w1' }, s.token)).status, 400, 'الأحد ليس بداية أسبوع');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w1' }, s.token)).json();
  assert.equal(r.mock, true, 'موسوم mock');
  assert.equal(r.chargeStatus, 'provisional', 'السعر مشتق ومعلن كمبدئي');
  assert.equal(r.items.length, 7);
  assert.ok(r.items[0].caption.includes('هودي') || r.items[0].caption.includes('كاب'), 'مبنية على منتجات المتجر');
  assert.equal(r.items[0].status, 'pending');
  assert.equal(r.balance, Math.round((20 - 1.4) * 100) / 100, 'خصم 1.4 = 7 × 0.2 الموثق');
});

test('عدم التكرار مرتبط بالحمولة ومحتفظ بالنتيجة: نفس المفتاح+محتوى يعيد الخطة، ومحتوى مختلف 409', async () => {
  const s = await mkShop('plan2@x.com');
  const first = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w2' }, s.token)).json();
  const bal = first.balance;
  const again = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w2' }, s.token);
  const a2 = await again.json();
  assert.equal(a2.duplicate, true);
  assert.equal(a2.plan.id, first.plan.id, 'نفس الخطة المحفوظة — نتيجة محتفظ بها');
  assert.equal(a2.balance, bal, 'لا خصم جديد');
  const conflict = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: '2026-12-05', idempotencyKey: 'w2' }, s.token);
  assert.equal(conflict.status, 409, 'نفس المفتاح بمحتوى مختلف مرفوض');
  const plans = await (await get(`/api/tenants/${s.tenantId}/plans`, s.token)).json();
  assert.equal(plans.plans.length, 1, 'خطة واحدة فقط');
});

test('إعادة توليد فاشل مسترد بمفتاحه القديم لا تمنح نجاحًا غير مدفوع', async () => {
  const s = await mkShop('plan3@x.com');
  process.env.AI_PROVIDER = 'failing-mock'; process.env.ALLOW_FAILING_MOCK = '1';
  try {
    const bad = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w3' }, s.token);
    assert.equal(bad.status, 502);
    assert.equal((await bad.json()).refunded, true);
  } finally { delete process.env.AI_PROVIDER; delete process.env.ALLOW_FAILING_MOCK; }
  const retry = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w3' }, s.token);
  assert.equal(retry.status, 409, 'المفتاح المسترد لا يولّد نجاحًا غير مدفوع');
  // سجل العملية معمّر: فشل ومُسترد بمبلغه المجمّد
  const op = (await pools.adminPool.query("select status, charged_points::float8 as pts from operations where tenant_id=$1 and idempotency_key='w3'", [s.tenantId])).rows[0];
  assert.equal(op.status, 'failed_refunded');
  assert.equal(op.pts, 1.4, 'المبلغ المجمّد من وقت الخصم');
  const bal = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  assert.equal(bal, 20, 'الرصيد كامل — لا خصم بلا نتيجة ولا نتيجة بلا خصم');
  const fresh = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w3-new' }, s.token);
  assert.equal(fresh.status, 201, 'مفتاح جديد يعمل');
});

test('نافذة انقطاع العملية: خصم بلا إكمال يُكشف 409 ولا ينتج نجاحًا زائفًا', async () => {
  const s = await mkShop('planx@x.com');
  // محاكاة انقطاع بعد الخصم: قيد idempotency مشحون + صف عملية بحالة charged بلا نتيجة
  await pools.adminPool.query("insert into idempotency_keys (tenant_id, key, payload_hash, outcome) values ($1, 'w-crash', $2, 'charged')",
    [s.tenantId, (await import('node:crypto')).createHash('sha256').update(JSON.stringify({ weekStart: WEEK })).digest('hex').slice(0, 16)]);
  await pools.adminPool.query("insert into operations (id, tenant_id, kind, idempotency_key, status, charged_points) values ('op_crash', $1, 'content-plan', 'w-crash', 'charged', 12)", [s.tenantId]);
  const retry = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w-crash' }, s.token);
  assert.equal(retry.status, 409, 'عملية غير مكتملة تُكشف وتُطابَق يدويًا');
  const bal = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  assert.equal(bal, 20, 'لا خصم مضاعف أثناء المطابقة');
});

test('تسوية العمليات العالقة: مشغّل يسترد بالمبلغ المجمّد والمفتاح يُقفل', async () => {
  const s = await mkShop('planrec@x.com');
  const ok = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w-stuck' }, s.token);
  assert.equal(ok.status, 201, 'خطة حقيقية مكتملة');
  // محاكاة انقطاع حقيقي بعد الخصم الذرّي: العملية عالقة بلا نتيجة منذ ساعة
  await pools.adminPool.query(
    "update operations set status='charged', result=null, completed_at=null, created_at=now() - interval '1 hour', lease_expires_at=now() - interval '55 minutes' where tenant_id=$1 and idempotency_key='w-stuck'", [s.tenantId]);
  await pools.adminPool.query('delete from plan_items where plan_id in (select id from content_plans where tenant_id=$1)', [s.tenantId]);
  await pools.adminPool.query('delete from content_plans where tenant_id=$1', [s.tenantId]);
  // غير المشغّل ممنوع من التسوية
  assert.equal((await post('/api/platform/operations/reconcile', {}, s.token)).status, 403);
  // مشغّل عبر التوفير (إعداد اختبار فقط — منح مباشر)
  const { randomBytes: rb } = await import('node:crypto');
  await pools.adminPool.query("insert into users (id, email, password_hash, is_platform_admin) values ($1,$2,crypt('op-pass-123', gen_salt('bf')),true)",
    ['usr_' + rb(9).toString('hex'), 'op@wakeel.app']);
  const op = await (await post('/api/login', { email: 'op@wakeel.app', password: 'op-pass-123' })).json();
  const rec = await (await post('/api/platform/operations/reconcile', { olderThanMinutes: 15 }, op.token)).json();
  assert.equal(rec.found, 1); assert.equal(rec.resolved.length, 1);
  assert.equal(rec.resolved[0].refundedPoints, 1.4, 'الاسترداد بالمبلغ المجمّد وقت الخصم');
  const opRow = (await pools.adminPool.query("select status from operations where tenant_id=$1 and idempotency_key='w-stuck'", [s.tenantId])).rows[0];
  assert.equal(opRow.status, 'failed_refunded');
  const bal = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  assert.equal(bal, 20, 'الرصيد كامل بعد التسوية');
  const retry = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w-stuck' }, s.token);
  assert.equal(retry.status, 409, 'المفتاح المسوّى مقفل — لا خصم مضاعف');
  // لا شيء عالق بعد التسوية
  const rec2 = await (await post('/api/platform/operations/reconcile', {}, op.token)).json();
  assert.equal(rec2.found, 0);
  // عملية داخل مهلة إيجارها (عمل بطيء جارٍ) لا تُشبه انقطاعًا ولا تُسوّى
  const s2 = await mkShop('planlease@x.com');
  const ok2 = await post(`/api/tenants/${s2.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w-lease' }, s2.token);
  assert.equal(ok2.status, 201);
  await pools.adminPool.query(
    "update operations set status='charged', result=null, completed_at=null, created_at=now() - interval '1 hour', lease_expires_at=now() + interval '1 hour' where tenant_id=$1 and idempotency_key='w-lease'", [s2.tenantId]);
  const rec3 = await (await post('/api/platform/operations/reconcile', { olderThanMinutes: 0 }, op.token)).json();
  assert.ok(!rec3.resolved.some((r) => r.key === 'w-lease'), 'الإيجار غير المنتهي يحمي العمل الجارِي من التسوية');
  assert.ok((await pools.adminPool.query("select status from operations where idempotency_key='w-lease'")).rows[0].status === 'charged', 'ما زالت بلا تسوية');
  const bal2 = (await (await get(`/api/tenants/${s2.tenantId}/credits/balance`, s2.token)).json()).balance;
  assert.equal(bal2, 18.6, 'لا استرداد لعملية داخل إيجارها');
});

test('الموافقة مرتبطة بالنص: التعديل يبطلها، والجدولة تتطلب اعتمادًا كاملًا', async () => {
  const s = await mkShop('plan4@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w4' }, s.token)).json();
  const pid = r.plan.id;
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/${pid}/approve`, {}, s.token)).status, 409, 'عناصر معلقة تمنع الاعتماد');
  // اعتماد بلا نسخة يُرفض
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/approve`, {}, s.token)).status, 400, 'الاعتماد يلزم النسخة');
  for (const it of r.items) await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token);
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/${pid}/approve`, {}, s.token)).status, 200);
  // تعديل بعد الاعتماد يبطل الموافقة (يرفع النسخة) ويعيد الخطة مسودة
  const ed = await (await post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/edit`, { caption: 'نص معدل يدويًا' }, s.token)).json();
  assert.equal(ed.approvalInvalidated, true);
  // مراجع متأخر: اعتماد نسخة قديمة بعد التعديل يُرفض 409
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/approve`, { expectedVersion: 1 }, s.token)).status, 409, 'نسخة قديمة تُرفض');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/${pid}/schedule`, {}, s.token)).status, 409, 'لا جدولة بعد إبطال الموافقة');
  const plan = await (await get(`/api/tenants/${s.tenantId}/plans/${pid}`, s.token)).json();
  assert.equal(plan.plan.status, 'draft', 'الخطة عادت مسودة');
  assert.equal(plan.items[0].status, 'pending', 'العنصر المعدل فقد موافقته');
  assert.equal(plan.items[0].captionMock, false, 'النص اليدوي ليس mock');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/approve`, { expectedVersion: 2 }, s.token)).status, 200, 'النسخة الحالية تعتمد');
});

test('سباق اعتماد/تعديل على عنصر واحد: نتيجة متسقة مهما كان الفائز', async () => {
  const s = await mkShop('planrace@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'wr1' }, s.token)).json();
  const it = r.items[0];
  const [ap, ed] = await Promise.all([
    post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token),
    post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/edit`, { caption: 'نص متسابق' }, s.token),
  ]);
  const plan = await (await get(`/api/tenants/${s.tenantId}/plans/${r.plan.id}`, s.token)).json();
  const item = plan.items.find((i) => i.id === it.id);
  // ثابت السلامة: لا عنصر «معتمد» على نص لم يراجعه المعتمِد
  if (item.status === 'approved') {
    assert.equal(ap.status, 200); assert.equal(item.version, it.version, 'اعتماد سليم على النسخة المراجعة');
  } else {
    assert.equal(item.status, 'pending');
    assert.equal(item.version, it.version + 1, 'التعديل رفع النسخة وأبطل الاعتماد');
  }
  assert.ok(ap.status === 200 || ap.status === 409, 'لا حالة وسيطة مسربة');
});

test('سباق اعتماد خطة مع تعديل عنصر: لا خطة معتمدة بعناصر معلقة', async () => {
  const s = await mkShop('planrace2@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'wr2' }, s.token)).json();
  for (const it of r.items) await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token);
  const pid = r.plan.id;
  await Promise.all([
    post(`/api/tenants/${s.tenantId}/plans/${pid}/approve`, {}, s.token),
    post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/edit`, { caption: 'تعديل متسابق مع اعتماد الخطة' }, s.token),
  ]);
  const plan = await (await get(`/api/tenants/${s.tenantId}/plans/${pid}`, s.token)).json();
  const pending = plan.items.filter((i) => i.status === 'pending').length;
  if (plan.plan.status === 'approved') assert.equal(pending, 0, 'خطة معتمدة بلا عناصر معلقة');
  else assert.equal(plan.plan.status, 'draft', 'التعديل أبطل الاعتماد بإعادة المسودة');
});

test('رفض عنصر: قرار مراجعة مرتبط بالنسخة، ورفض معتمد يبطل الخطة', async () => {
  const s = await mkShop('planrej@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'wrj' }, s.token)).json();
  const pid = r.plan.id; const it = r.items[0];
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/reject`, {}, s.token)).status, 400, 'الرفض يلزم النسخة');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/reject`, { expectedVersion: 99 }, s.token)).status, 409, 'نسخة قديمة تُرفض');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/reject`, { expectedVersion: it.version }, s.token)).status, 200);
  for (const rest of r.items.slice(1)) await post(`/api/tenants/${s.tenantId}/plans/items/${rest.id}/approve`, { expectedVersion: rest.version }, s.token);
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/${pid}/approve`, {}, s.token)).status, 200, 'مرفوض لا يحجب اعتماد الخطة');
  // جدولة تعتمد المعتمدين فقط — المرفوض لا يُجدول
  const sch = await (await post(`/api/tenants/${s.tenantId}/plans/${pid}/schedule`, {}, s.token)).json();
  assert.equal(sch.items.filter((i) => i.status === 'scheduled').length, 6, 'المعتمدون فقط');
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/reject`, { expectedVersion: it.version }, s.token)).status, 409, 'خطة مجدولة: الرفض مجمّد');
});

test('الجدولة: 18:00 بتوقيت القاهرة لكل يوم، وتكرار التنفيذ idempotent', async () => {
  const s = await mkShop('plan5@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w5' }, s.token)).json();
  for (const it of r.items) await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token);
  await post(`/api/tenants/${s.tenantId}/plans/${r.plan.id}/approve`, {}, s.token);
  const sch = await (await post(`/api/tenants/${s.tenantId}/plans/${r.plan.id}/schedule`, {}, s.token)).json();
  assert.equal(sch.simulated, true, 'موسومة كجدولة محلية لا نشر فعلي');
  const first = sch.items.find((i) => i.dayIndex === 0);
  // السبت 28 نوفمبر 2026 18:00 القاهرة (UTC+2) = 16:00Z
  assert.equal(new Date(first.scheduledAt).toISOString(), WEEK+'T16:00:00.000Z', 'توقيت القاهرة محسوب صح');
  const last = sch.items.find((i) => i.dayIndex === 6);
  assert.equal(new Date(last.scheduledAt).toISOString(), new Date(Date.parse(WEEK+'T16:00:00.000Z')+6*864e5).toISOString());
  const again = await (await post(`/api/tenants/${s.tenantId}/plans/${r.plan.id}/schedule`, {}, s.token)).json();
  assert.equal(again.already, true, 'تكرار التنفيذ idempotent — لا تنفيذ مضاعف');
  const plan = await (await get(`/api/tenants/${s.tenantId}/plans/${r.plan.id}`, s.token)).json();
  assert.equal(new Date(plan.items[0].scheduledAt).toISOString(), WEEK+'T16:00:00.000Z', 'المواعيد لم تتغير');
  // عنصر مجدول لا يُعدّل
  assert.equal((await post(`/api/tenants/${s.tenantId}/plans/items/${r.items[0].id}/edit`, { caption: 'x' }, s.token)).status, 409);
});

test('الصلاحيات: قسم calendar مطلوب، ومستأجر آخر 404', async () => {
  const owner = await mkShop('plan6@x.com');
  const member = await signup('plan6m@x.com');
  await post(`/api/tenants/${owner.tenantId}/members`, { email: 'plan6m@x.com', sections: ['products'] }, owner.token);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w6' }, member.token)).status, 403);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/plans`, member.token)).status, 403);
  const other = await mkShop('plan7@x.com');
  const mine = await (await post(`/api/tenants/${owner.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w6' }, owner.token)).json();
  assert.equal((await get(`/api/tenants/${owner.tenantId}/plans/${mine.plan.id}`, other.token)).status, 404);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/plans/${mine.plan.id}/approve`, {}, other.token)).status, 404);
});

test('حد النشر: أسبوع ماضٍ يُرفض جدولته، وتزامن الجدولة ينتج تنفيذًا واحدًا', async () => {
  const s = await mkShop('plan8@x.com');
  const old = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: '2026-11-14', idempotencyKey: 'w8' }, s.token)).json();
  for (const it of old.items) await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token);
  await post(`/api/tenants/${s.tenantId}/plans/${old.plan.id}/approve`, {}, s.token);
  const schOld = await post(`/api/tenants/${s.tenantId}/plans/${old.plan.id}/schedule`, {}, s.token);
  assert.equal(schOld.status, 409, 'مواعيد ماضية مرفوضة');
  assert.ok((await schOld.json()).error.includes('الماضي'));

  const s2 = await mkShop('plan9@x.com');
  const r = await (await post(`/api/tenants/${s2.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w9' }, s2.token)).json();
  for (const it of r.items) await post(`/api/tenants/${s2.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s2.token);
  await post(`/api/tenants/${s2.tenantId}/plans/${r.plan.id}/approve`, {}, s2.token);
  const [x, y] = await Promise.all([
    post(`/api/tenants/${s2.tenantId}/plans/${r.plan.id}/schedule`, {}, s2.token),
    post(`/api/tenants/${s2.tenantId}/plans/${r.plan.id}/schedule`, {}, s2.token)]);
  const bodies = [await x.json(), await y.json()];
  assert.equal(bodies.filter((b) => b.already).length, 1, 'تنفيذان متزامنان → واحد فعلي وواحد already');
  const plan = await (await get(`/api/tenants/${s2.tenantId}/plans/${r.plan.id}`, s2.token)).json();
  assert.ok(plan.items.every((i) => i.status === 'scheduled'), 'كل عنصر مجدول مرة واحدة');
});

test('المحتوى المولّد مؤسس على حقائق المتجر فقط — لا ادعاءات تسويقية غير مدعومة', async () => {
  const s = await mkShop('plan10@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: WEEK, idempotencyKey: 'w10' }, s.token)).json();
  const banned = ['الأكثر طلبًا', 'الأكثر مبيعًا', 'لفترة محدودة', 'عرض خاص', 'خصم', 'كل المحافظات', 'جديد في المتجر'];
  for (const it of r.items) {
    for (const b of banned) assert.ok(!it.caption.includes(b), `ادعاء غير مدعوم: ${b}`);
    assert.ok(/بسعر (500|200) جنيه/.test(it.caption), 'السعر الحقيقي حاضر');
    assert.ok(it.caption.includes('متوفر'), 'حالة التوفر حاضرة');
    assert.ok(!/\(\d+ قطعة\)|مخزون \d/.test(it.caption), 'لا أعداد مخزون داخلية في محتوى عام — تعليمات المالك 2026-11-22');
    assert.ok(it.caption.includes('الدفع عند الاستلام'), 'حقيقة نموذج البيع');
  }
  const cap = await (await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 500, idempotencyKey: 'cap-g1' }, s.token)).json();
  for (const b of banned) assert.ok(!cap.caption.text.includes(b), `كابشن بادعاء: ${b}`);
});

test('التوقيت عبر DST: أسبوع يونيو 2027 (توقيت صيفي UTC+3) = 15:00Z', async () => {
  const s = await mkShop('plan11@x.com');
  const r = await (await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: '2027-06-05', idempotencyKey: 'w11' }, s.token)).json();
  for (const it of r.items) await post(`/api/tenants/${s.tenantId}/plans/items/${it.id}/approve`, { expectedVersion: it.version }, s.token);
  await post(`/api/tenants/${s.tenantId}/plans/${r.plan.id}/approve`, {}, s.token);
  const sch = await (await post(`/api/tenants/${s.tenantId}/plans/${r.plan.id}/schedule`, {}, s.token)).json();
  assert.equal(new Date(sch.items[0].scheduledAt).toISOString(), '2027-06-05T15:00:00.000Z', 'صيف القاهرة UTC+3');
});
