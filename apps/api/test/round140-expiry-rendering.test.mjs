import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 140 (مراجعة 139): انتهاء الدفعة NULL حالة طبيعية حالية (ترحيل 053 —
// بلا انتهاء بقرار المالك) وليس تاريخ 1970. العرض أُصلح في الواجهتين؛ هذا
// الاختبار يثبّت عقد البيانات الذي يعتمد عليه العرض: تسجيل حقيقي حالي (تجربة
// بلا انتهاء)، شحنة معتمدة حقيقية (بلا انتهاء)، ودفعة قديمة بتاريخ صالح
// (تُعاد كما هي) — عبر كشف التاجر وتفصيل المشغّل معًا. اللقطات المرفقة تثبت
// عرض «بدون انتهاء» والتاريخ الفعلي في البكسلات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5545';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
});
after(async () => { await pools.stop(); });

test('التسجيل الحالي والشحنة المعتمدة بلا انتهاء، والدفعة المؤرخة تُعاد بتاريخها', async () => {
  // تسجيل حقيقي حالي بالمسار الكامل
  const s = await repo.signup({ email: 'exp140@x.test', password: 'test-only-password', businessName: 'متجر الانتهاء' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);

  // شحنة حقيقية عبر المسار الكامل: طلب ثم اعتماد بدور المنصة
  const op = await repo.signup({ email: 'op140@x.test', password: 'test-only-password', businessName: 'منصة' });
  await pools.adminPool.query('update users set is_platform_admin = true where id = $1', [op.userId]);
  const opUser = await repo.userByToken(op.token);
  const tp = await repo.requestTopup(user, s.tenantId, { points: 500, note: 'تحويل تجريبي' });
  const dec = await repo.decideTopup(opUser, tp.topup.id, 'approved');
  assert.equal(dec.ok, true);

  // دفعة مؤرخة بقيمة صالحة (النمط القديم قبل 053 / أي سياسة مستقبلية)
  const future = new Date('2027-06-01T00:00:00Z');
  await pools.adminPool.query(
    `insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
     values ('bat_dated140', $1, 100, 100, 'topup', $2, 'topup:legacy140')`, [s.tenantId, future]);

  // عقد كشف التاجر
  const st = await repo.usageStatement(user, s.tenantId, {});
  assert.ok(st.statement, JSON.stringify(st));
  const byId = Object.fromEntries(st.statement.batches.map((b) => [b.id, b]));
  const trial = Object.values(byId).find((b) => b.kind === 'trial');
  assert.equal(trial.expiresAt, null, 'دفعة التجربة الحالية بلا انتهاء — NULL لا تاريخ');
  const topupBatch = Object.values(byId).find((b) => b.kind === 'topup' && b.id !== 'bat_dated140');
  assert.equal(topupBatch.expiresAt, null, 'دفعة الشحنة المعتمدة الحالية بلا انتهاء — NULL لا تاريخ');
  assert.equal(new Date(byId.bat_dated140.expiresAt).toISOString(), future.toISOString(),
    'الدفعة المؤرخة تُعاد بتاريخها الصالح لا NULL ولا 1970');

  // نفس العقد عبر تفصيل المشغّل
  const det = await repo.platformTenantDetail(opUser, s.tenantId);
  assert.ok(det.detail, JSON.stringify(det));
  const dById = Object.fromEntries(det.detail.batches.map((b) => [b.id, b]));
  assert.equal(Object.values(dById).find((b) => b.kind === 'trial').expiresAt, null);
  assert.equal(new Date(dById.bat_dated140.expiresAt).toISOString(), future.toISOString());

  // لا قيمة epoch في أي دفعة عبر القراءتين
  for (const b of [...st.statement.batches, ...det.detail.batches]) {
    if (b.expiresAt !== null) assert.ok(new Date(b.expiresAt).getFullYear() > 2000, `دفعة ${b.id} تعرض تاريخًا وهميًا`);
  }
});
