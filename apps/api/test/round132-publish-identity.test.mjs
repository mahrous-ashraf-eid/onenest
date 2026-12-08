import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 132 (مراجعة 129/130): هوية عملية النشر الدائمة — إعادة بعد نجاح بلا نداء،
// استئناف pending يعيد استخدام الحاوية، انهيار غامض يسوَّى ولا يُعاد نشره.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5532';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { publishLocalContent } = await import('../src/workers/local-publish.mjs');

let pools, repo, n = 0;
before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => pools.stop());

const q = (s, sql, args = []) => withCtx(pools.appPool, s.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function scene() {
  const s = await repo.signup({ email: `pid${++n}@x.test`, password: 'test-only-password', businessName: 'PI' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const grant = await q(s, "select create_local_cost_grant('ig-acc','content-publish','ig:900111222','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", []);
  const hash = (await pools.adminPool.query("select encode(digest('env'||$1,'sha256'),'hex') h", ['i' + n])).rows[0].h;
  const rs = await q(s, 'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [grant.id, grant.revision, 'publish:i' + n, hash, 'USD', 6, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  return { s, grant, rs };
}
const mk = (log, over = {}) => ({
  checkPublishingLimit: () => Promise.resolve({ state: 'known', quotaUsage: 0, quotaTotal: 25, retrySafe: false }),
  createContainer: () => { log.push('create'); return Promise.resolve({ state: 'accepted', containerId: '9001001', retrySafe: false }); },
  getContainerStatus: () => { log.push('status'); return Promise.resolve({ state: 'ready', containerId: '9001001', retrySafe: false }); },
  publishContainer: () => { log.push('publish'); return Promise.resolve({ state: 'accepted', publishId: '9001002', retrySafe: false }); },
  ...over,
});
const run = (x, client) => publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: '900111222', imageUrl: 'https://media.example.test/p.jpg', caption: 'x', client });

test('إعادة بعد نجاح: نتيجة النشر المحفوظة تعاد بلا أي نداء مزوّد', async () => {
  const x = await scene();
  const log1 = [];
  const first = await run(x, mk(log1));
  assert.equal(first.dispatched, true);
  assert.deepEqual(log1, ['create', 'status', 'publish']);
  const log2 = [];
  const second = await run(x, mk(log2));
  assert.equal(second.dispatched, true);
  assert.equal(second.outcome, 'replay');
  assert.equal(second.publishId, '9001002');
  assert.deepEqual(log2, [], 'لا نداء مزوّد في الإعادة');
});

test('استئناف pending: الحاوية المعروفة تُعاد استخدامها — بلا إنشاء ثانٍ', async () => {
  const x = await scene();
  const log1 = [];
  const pendingClient = mk(log1, { getContainerStatus: () => { log1.push('status'); return Promise.resolve({ state: 'pending', containerId: '9001001', containerStatus: 'IN_PROGRESS', retrySafe: false }); } });
  const first = await run(x, pendingClient);
  assert.equal(first.stage, 'container-pending');
  assert.equal(first.containerId, '9001001');
  assert.deepEqual(log1, ['create', 'status']);
  const log2 = [];
  const second = await run(x, mk(log2));
  assert.equal(second.dispatched, true, JSON.stringify(second));
  assert.deepEqual(log2, ['status', 'publish'], 'استئناف من الحاوية المعروفة بلا إنشاء');
});

test('انهيار أثناء النشر (نتيجة مجهولة): يتحول reconciling ولا يُعاد النشر', async () => {
  const x = await scene();
  const log1 = [];
  const crashClient = mk(log1, { publishContainer: () => { log1.push('publish'); return Promise.resolve({ state: 'unknown', retrySafe: false }); } });
  const first = await run(x, crashClient);
  assert.equal(first.stage, 'publish');
  assert.equal(first.outcome, 'unknown');
  const row = (await pools.adminPool.query('select state, reconcile_reason from local_publish_operations where reservation_id=$1', [x.rs.id])).rows[0];
  assert.equal(row.state, 'reconciling');
  assert.equal(row.reconcile_reason, 'publish-outcome-unknown');
  const log2 = [];
  const second = await run(x, mk(log2));
  assert.equal(second.stage, 'reconciling');
  assert.deepEqual(log2, [], 'لا إعادة نشر بعد الغموض');
});

test('انهيار قبل تسجيل الحاوية: الصف dispatching من تشغيل سابق يتحول reconciling', async () => {
  const x = await scene();
  // محاكاة الانهيار: صف بُدئ وادُّعي الحجز ثم مات العامل قبل أي تسجيل
  await q(x.s, 'select publish_op_begin($1,$2,$3,$4) as r', [x.rs.id, '900111222', 'https://media.example.test/p.jpg', 'x']);
  const log = [];
  const r = await run(x, mk(log));
  assert.equal(r.stage, 'reconciling');
  assert.equal(r.reason, 'crash-before-container-recorded');
  assert.deepEqual(log, [], 'لا إنشاء جديد على أثر غامض');
});

test('توازٍ على الحجز نفسه: سلسلة مزوّد واحدة فقط (سياج الادعاء + هوية دائمة)', async () => {
  const x = await scene();
  const log = [];
  const slow = mk(log, { createContainer: async () => { log.push('create'); await new Promise((r) => setTimeout(r, 60)); return { state: 'accepted', containerId: '9001001', retrySafe: false }; } });
  const [r1, r2] = await Promise.all([run(x, slow), run(x, mk([]))]);
  const ok = [r1, r2].filter((r) => r.dispatched);
  assert.equal(ok.length, 1, JSON.stringify([r1, r2]));
  assert.equal(log.filter((k) => k === 'create').length, 1, 'إنشاء واحد فقط');
  assert.equal(log.filter((k) => k === 'publish').length, 1, 'نشر واحد فقط');
});

test('اختلاف الغلاف المقصود عند الاستئناف: تعارض صريح بلا أثر — لا نشر بالمحتوى القديم صامتًا', async () => {
  const x = await scene();
  const log1 = [];
  const pendingClient = mk(log1, { getContainerStatus: () => Promise.resolve({ state: 'pending', containerId: '9001001', containerStatus: 'IN_PROGRESS', retrySafe: false }) });
  const first = await run(x, pendingClient);
  assert.equal(first.stage, 'container-pending');
  const log2 = [];
  // نفس الحجز لكن تعليق مختلف
  const diverged = await publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: '900111222', imageUrl: 'https://media.example.test/p.jpg', caption: 'تعليق مختلف', client: mk(log2) });
  assert.equal(diverged.dispatched, false);
  assert.equal(diverged.stage, 'begin');
  assert.equal(diverged.error, 'operation-conflict');
  assert.deepEqual(log2, [], 'لا نداء مزوّد عند تعارض الغلاف');
});

test('إعادة بعد نجاح بحساب مختلف: تعارض صريح — لا إرجاع معرّف نشر قديم مضلل', async () => {
  const x = await scene();
  const first = await run(x, mk([]));
  assert.equal(first.dispatched, true);
  const log2 = [];
  const diverged = await publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: '777888999', imageUrl: 'https://media.example.test/p.jpg', caption: 'x', client: mk(log2) });
  assert.equal(diverged.dispatched, false);
  assert.equal(diverged.error, 'operation-conflict');
  assert.equal(diverged.publishId ?? null, null, 'لا معرّف نشر مضلل');
  assert.deepEqual(log2, [], 'لا نداء مزوّد');
});
