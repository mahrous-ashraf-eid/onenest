import{fixtureDatabaseDir}from'./fixture-database.mjs';
// تزامن الاعتمادات (طلب المراجع الدائم عند لمس الكريدت):
// قرار الشحنة والاسترداد تحت سباق حقيقي — سك واحد فقط في كل شكل، لا تعويض مضاعف،
// لا قرارين لطلب واحد، والمبالغ من صفوف مقفلة لا من مدخلات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5475';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());
// مالك منصة حقيقي: decided_by مفتاح أجنبي لجدول users — لا يصلح معرّف ملفوظ
let ADMIN;
const sigU = async (s) => ({ id: s.userId, sigTenant: s.tenantId, tenantSig: await repo.issueTenantContext(s.token, s.tenantId), _sessionHash: tokenHash(s.token) });
const sigCtxOf = async (s) => ({ userId: s.userId, tenantSig: await repo.issueTenantContext(s.token, s.tenantId), sessionHash: tokenHash(s.token) });
const balance = async (tenantId) =>
  (await pools.adminPool.query('select coalesce(sum(remaining),0)::float8 b from credit_batches where tenant_id=$1', [tenantId])).rows[0].b;
const batchCount = async (tenantId, kind, source) =>
  (await pools.adminPool.query('select count(*)::int c from credit_batches where tenant_id=$1 and kind=$2 and source=$3', [tenantId, kind, source])).rows[0].c;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  const op = await signup('op@wakeel.app');
  ADMIN = { id: op.userId, is_platform_admin: true };
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const newTopup = async (s, points = 500) => {
  const r = await repo.requestTopup(await sigU(s), s.tenantId, { points, note: 'شحنة سباق' });
  assert.ok(r.topup?.id, 'طلب شحنة مُنشأ: ' + JSON.stringify(r));
  return r.topup.id;
};

test('اعتماد متزامن ×5 لنفس الشحنة: قرار واحد يمر ودفعة واحدة تُسك', async () => {
  const s = await signup(`cc1-${Math.random()}@x.com`);
  const topId = await newTopup(s, 500);
  const before20 = await balance(s.tenantId);
  const res = await Promise.all([1, 2, 3, 4, 5].map(() => repo.decideTopup(ADMIN, topId, 'approved')));
  assert.equal(res.filter((r) => r.ok === true).length, 1, 'اعتماد واحد فقط');
  assert.equal(res.filter((r) => r.error === 409).length, 4, 'الباقي 409 «اتقرر قبل كده»');
  assert.equal(await batchCount(s.tenantId, 'topup', 'topup:' + topId), 1, 'دفعة واحدة هيكليًا');
  assert.equal(await balance(s.tenantId), before20 + 500, 'النقاط سُكت مرة واحدة');
  const st = await pools.adminPool.query('select status, count(*) over () n from topups where id=$1', [topId]);
  assert.equal(st.rows[0].status, 'approved');
});

test('اعتماد×رفض متزامنان: فائز واحد، ولا دفعة إن فاز الرفض', async () => {
  const s = await signup(`cc2-${Math.random()}@x.com`);
  for (let i = 0; i < 10; i++) {
    const topId = await newTopup(s, 1000);
    const [a, b] = await Promise.all([
      repo.decideTopup(ADMIN, topId, 'approved'),
      repo.decideTopup(ADMIN, topId, 'rejected'),
    ]);
    const winner = a.ok ? 'approved' : b.ok ? 'rejected' : null;
    assert.ok(winner, 'أحدهما فاز: ' + JSON.stringify([a, b]));
    assert.ok((a.ok ? b : a).error === 409, 'الخاسر 409');
    const st = (await pools.adminPool.query('select status from topups where id=$1', [topId])).rows[0].status;
    assert.equal(st, winner, 'الحالة المسجلة هي قرار الفائز');
    assert.equal(await batchCount(s.tenantId, 'topup', 'topup:' + topId), winner === 'approved' ? 1 : 0,
      'الدفعة تُسك فقط إن فاز الاعتماد');
  }
});

test('شحنتان مختلفتان متزامنتان: كلتاهما تنجحان في النهاية (دخان نجاح، لا برهان تسلسل)', async () => {
  const s = await signup(`cc3-${Math.random()}@x.com`);
  const before20 = await balance(s.tenantId);
  const [t1, t2] = [await newTopup(s, 500), await newTopup(s, 2000)];
  const [a, b] = await Promise.all([repo.decideTopup(ADMIN, t1, 'approved'), repo.decideTopup(ADMIN, t2, 'approved')]);
  assert.ok(a.ok && b.ok, 'كلا الاعتمادين نجح');
  assert.equal(await balance(s.tenantId), before20 + 2500);
});

test('استرداد متزامن ×4 بنفس المفتاح: واحد يعوّض والباقي duplicate بلا سك إضافي', async () => {
  const s = await signup(`cc4-${Math.random()}@x.com`);
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: 'cc4op', payloadHash: 'h', operation: { kind: 'caption' } });
  assert.ok(!d.error);
  const before = await balance(s.tenantId);
  const ctx = await sigCtxOf(s);
  const res = await Promise.all([1, 2, 3, 4].map(() =>
    repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:cc4op', refundOf: 'cc4op' }, null, ctx)));
  const minted = res.filter((r) => r.refundedPoints != null);
  assert.equal(minted.length, 1, 'سك تعويض واحد: ' + JSON.stringify(res));
  // كل نتيجة غير الفائز الفعلي (أيًّا كان موضعها): duplicate أو 409 فحص — لا افتراض لترتيب الإطلاق
  const losers = res.filter((r) => r.refundedPoints == null);
  assert.equal(losers.length, 3);
  assert.ok(losers.every((r) => r.duplicate === true || r.error === 409), 'لا أخطاء غير متوقعة: ' + JSON.stringify(res));
  const batches = await pools.adminPool.query("select count(*)::int c from credit_batches where tenant_id=$1 and kind='refund'", [s.tenantId]);
  assert.equal(batches.rows[0].c, 1, 'دفعة استرداد واحدة');
  assert.equal(await balance(s.tenantId), before + 0.2, 'التعويض وصل مرة واحدة');
  assert.equal((await pools.adminPool.query("select status from operations where idempotency_key='cc4op'")).rows[0].status, 'failed_refunded');
});

test('استرداد متزامن ×4 بمفاتيح مختلفة: واحد يعوّض والباقي 409 بلا أثر', async () => {
  const s = await signup(`cc5-${Math.random()}@x.com`);
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: 'cc5op', payloadHash: 'h', operation: { kind: 'caption' } });
  assert.ok(!d.error);
  const before = await balance(s.tenantId);
  const ctx = await sigCtxOf(s);
  const res = await Promise.all([1, 2, 3, 4].map((i) =>
    repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:cc5op:' + i, refundOf: 'cc5op' }, null, ctx)));
  const minted = res.filter((r) => r.refundedPoints != null);
  assert.equal(minted.length, 1, 'سك واحد فقط رغم مفاتيح مختلفة: ' + JSON.stringify(res));
  assert.equal(res.filter((r) => r.error === 409).length, 3, 'الخاسرون 409 سباق');
  const batches = await pools.adminPool.query("select count(*)::int c from credit_batches where tenant_id=$1 and kind='refund'", [s.tenantId]);
  assert.equal(batches.rows[0].c, 1, 'دفعة استرداد واحدة هيكليًا');
  assert.equal(await balance(s.tenantId), before + 0.2, 'لا تعويض مضاعف');
});

test('قرار شحنة مع قراءات رصيد متوازية: دخان رؤية — لا قيمة سالبة ولا نصف-سك ظاهر في العينة', async () => {
  // نطاق صادق: فحص دخان محدود على 10 قراءات — لا يثبت ذرّية عبر الدفاتر، فقط أن
  // مجموع remaining الظاهر في العينة كان قيمة كاملة (قبل السك أو بعده)
  const s = await signup(`cc6-${Math.random()}@x.com`);
  const topId = await newTopup(s, 500);
  const reads = [];
  const approve = repo.decideTopup(ADMIN, topId, 'approved');
  for (let i = 0; i < 10; i++) reads.push(balance(s.tenantId));
  await Promise.all([approve, ...reads]);
  const seen = await Promise.all(reads);
  for (const b of seen) assert.ok(b === 20 || b === 520, `قراءة ذرية في العينة: إما قبل أو بعد السك كاملًا — وجد ${b}`);
});
