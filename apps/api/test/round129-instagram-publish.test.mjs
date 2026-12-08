import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 129 (P4): محوّل إنستجرام المحلي + عامل النشر — حدّ النشر يُقرأ من
// المزوّد الوهمي (لا رقم مثبت)، دورة حاوية→حالة→نشر، EXPIRED يمنع النشر،
// الرفض يحرر بلا كلفة، المجهول يحتفظ بالحجز. تمرين محلي؛ sendAuthorized=false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.PG_PORT = '5525';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const ig = await import('../src/providers/instagram-client.mjs');
const { publishLocalContent } = await import('../src/workers/local-publish.mjs');

let pools, repo, fake, fakePort, n = 0;
const TOKEN = 'fixture-ig-token';
const IG_USER = '900111222';
const IMG = 'https://media.example.test/p/1.jpg';
// حالة المزوّد الوهمي القابلة للضبط لكل اختبار
const st = { quotaUsage: 0, quotaTotal: 25, containerStatus: 'FINISHED', reject: null, drop: new Set() };
const fakeLog = { requests: [] };

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const u = req.url;
      if (st.drop.has(u)) { req.socket.destroy(); return; }
      if (req.headers.authorization !== `Bearer ${TOKEN}` || st.reject === '*') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { code: 190, message: 'bad token' } }));
      }
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      let m;
      if ((m = u.match(/^\/v\d+\.0\/(\d+)\/content_publishing_limit$/)))
        return send(200, { data: [{ quota_usage: st.quotaUsage, quota_total: st.quotaTotal }] });
      if ((m = u.match(/^\/v\d+\.0\/(\d+)\/media$/)) && req.method === 'POST') {
        const b = JSON.parse(raw);
        fakeLog.requests.push({ kind: 'create', body: b });
        return send(200, { id: '9001001' });
      }
      if ((m = u.match(/^\/v\d+\.0\/([^/?]+)\?fields=status_code$/)))
        return send(200, { id: m[1], status_code: st.containerStatus });
      if ((m = u.match(/^\/v\d+\.0\/(\d+)\/media_publish$/)) && req.method === 'POST') {
        fakeLog.requests.push({ kind: 'publish', body: JSON.parse(raw) });
        st.quotaUsage++;
        return send(200, { id: '9001002' });
      }
      send(404, {});
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(async () => { await new Promise((r) => fake.close(r)); await pools.stop(); });

const q = (s, sql, args = []) => withCtx(pools.appPool, s.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function scene() {
  const s = await repo.signup({ email: `ig${++n}@x.test`, password: 'test-only-password', businessName: 'IG' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const grant = await q(s, "select create_local_cost_grant('ig-acc','content-publish','ig:" + IG_USER + "','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", []);
  const hash = (await pools.adminPool.query("select encode(digest('env'||$1,'sha256'),'hex') h", ['item-' + n])).rows[0].h;
  const rs = await q(s, 'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r',
    [grant.id, grant.revision, 'publish:item-' + n, hash, 'USD', 6, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  assert.equal(rs.state, 'held', JSON.stringify(rs));
  return { s, grant, rs };
}
const client = {
  checkPublishingLimit: ({ igUserId }) => ig.checkPublishingLimit({ baseUrl: `http://127.0.0.1:${fakePort}`, igUserId, token: TOKEN }),
  createContainer: ({ igUserId, imageUrl, caption }) => ig.createContainer({ baseUrl: `http://127.0.0.1:${fakePort}`, igUserId, token: TOKEN, imageUrl, caption }),
  getContainerStatus: ({ containerId }) => ig.getContainerStatus({ baseUrl: `http://127.0.0.1:${fakePort}`, containerId, token: TOKEN }),
  publishContainer: ({ igUserId, creationId }) => ig.publishContainer({ baseUrl: `http://127.0.0.1:${fakePort}`, igUserId, token: TOKEN, creationId }),
};
const run = (x) => publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: IG_USER, imageUrl: IMG, caption: 'منشور تجريبي', client });
const resetFake = () => { st.quotaUsage = 0; st.quotaTotal = 25; st.containerStatus = 'FINISHED'; st.reject = null; st.drop = new Set(); };

test('المسار الكامل: حدّ معروف → حاوية → FINISHED → نشر مقبول؛ الحجز يبقى محتجزًا بلا دليل فوترة', async () => {
  resetFake();
  const x = await scene();
  const r = await run(x);
  assert.equal(r.dispatched, true, JSON.stringify(r));
  assert.equal(r.publishId, '9001002');
  assert.equal(r.sendAuthorized, false);
  const kinds = fakeLog.requests.map((z) => z.kind);
  assert.deepEqual(kinds, ['create', 'publish']);
  assert.equal(fakeLog.requests[0].body.image_url, IMG);
  assert.equal(fakeLog.requests[1].body.creation_id, '9001001');
  const g = (await pools.adminPool.query('select reserved, spent from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '30');
  assert.equal(g.spent, '0');
});

test('نفاد الحصة المقروءة من المزوّد: لا إنشاء حاوية، تحرير بلا كلفة', async () => {
  resetFake(); st.quotaUsage = 25;
  const x = await scene();
  const before = fakeLog.requests.length;
  const r = await run(x);
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'quota');
  assert.equal(r.quota, 'exhausted');
  assert.equal(r.settled, 'released');
  assert.equal(fakeLog.requests.length, before, 'لا نداء منفِّذ بعد الحصة');
  const g = (await pools.adminPool.query('select reserved from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '0');
});

test('غموض حدّ النشر: إيقاف صريح بلا افتراض سعة والحجز محتجز', async () => {
  resetFake(); st.drop = new Set([`/v27.0/${IG_USER}/content_publishing_limit`]);
  const x = await scene();
  const r = await run(x);
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'quota');
  assert.equal(r.quota, 'unknown');
  assert.equal(r.settled, undefined);
  const g = (await pools.adminPool.query('select reserved from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '30', 'الغموض يحتفظ بالحجز');
});

test('حاوية منتهية EXPIRED: لا نشر، تحرير بلا كلفة', async () => {
  resetFake(); st.containerStatus = 'EXPIRED';
  const x = await scene();
  const before = fakeLog.requests.length;
  const r = await run(x);
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'container-status');
  assert.equal(r.outcome, 'expired');
  assert.equal(r.settled, 'released');
  assert.ok(!fakeLog.requests.slice(before).some((z) => z.kind === 'publish'), 'لا نشر لحاوية منتهية');
});

test('انقطاع النقل عند إنشاء الحاوية: unknown يحتفظ بالحجز موسومًا؛ لا-charge لاحق يُرفض', async () => {
  resetFake(); st.drop = new Set([`/v27.0/${IG_USER}/media`]);
  const x = await scene();
  const r = await run(x);
  assert.equal(r.stage, 'create-container');
  assert.equal(r.outcome, 'unknown');
  assert.equal(r.settled, 'held');
  const rs = (await pools.adminPool.query('select state, outcome_uncertain from local_cost_reservations where id=$1', [x.rs.id])).rows[0];
  assert.equal(rs.state, 'held');
  assert.equal(rs.outcome_uncertain, true);
  const late = await q(x.s, 'select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [x.rs.id, 'settle:late:nc', 'no-charge', 0, 'USD', 6]);
  assert.equal(late.error, 'reconciliation-required');
});

test('رفض المزوّد عند النشر: لا تنفيذ مدفوع — تحرير بلا كلفة', async () => {
  resetFake();
  const x = await scene();
  const badClient = { ...client, publishContainer: () => Promise.resolve({ state: 'rejected', providerCode: 10, retrySafe: false }) };
  const r = await publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: IG_USER, imageUrl: IMG, caption: 'x', client: badClient });
  assert.equal(r.stage, 'publish');
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.providerCode, 10);
  assert.equal(r.settled, 'released');
});

test('إلغاء المنحة قبل الإرسال: البوابة توقف بلا أي نداء مزوّد', async () => {
  resetFake();
  const x = await scene();
  await q(x.s, 'select revoke_local_cost_grant($1) as r', [x.grant.id]);
  const before = fakeLog.requests.length;
  const r = await run(x);
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'gate');
  assert.ok(r.reasons.includes('grant-revoked'));
  assert.equal(fakeLog.requests.length, before);
});

test('منحة بفئة غير content-publish تُرفض wrong-action-class', async () => {
  resetFake();
  const s = await repo.signup({ email: `igx${++n}@x.test`, password: 'test-only-password', businessName: 'IGX' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const grant = await q(s, "select create_local_cost_grant('ig-acc','sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", []);
  const hash = (await pools.adminPool.query("select encode(digest('env','sha256'),'hex') h", [])).rows[0].h;
  const rs = await q(s, 'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [grant.id, grant.revision, 'publish:wrong', hash, 'USD', 6, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  const r = await publishLocalContent({ query: (sql, args) => q(s, sql, args), grantId: grant.id, grantRevision: grant.revision, reservationId: rs.id, igUserId: IG_USER, imageUrl: IMG, caption: 'x', client });
  assert.equal(r.stage, 'gate');
  assert.ok(r.reasons.includes('wrong-action-class'));
});
