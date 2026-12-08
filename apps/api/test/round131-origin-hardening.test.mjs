import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 131 (مراجعة 129/130): فشل مغلق بلا أصل محسوم، حدّ إعادة ضبط الصفحة،
// وسياج تزامن عامل النشر + برهان انهيار/استئناف. تمرين محلي؛ sendAuthorized=false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5527';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { publishLocalContent } = await import('../src/workers/local-publish.mjs');

let pools, repo, app, appPort, n = 0;
const DEST = '+201012345678';
const SECRET = 'fixture-secret-page-rcfg';

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 10000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appPort = app.address().port;
});
after(async () => { await new Promise((r) => app.close(r)); await pools.stop(); });

const q = (sc, sql, args = []) => withCtx(pools.appPool, sc.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function user() {
  const s = await repo.signup({ email: `oh${++n}@x.test`, password: 'test-only-password', businessName: 'OH' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const u = await repo.userByToken(s.token);
  u._sessionHash = tokenHash(s.token); u.sigTenant = s.tenantId; u.tenantSig = s.ctx.tenantSig;
  return { s, u };
}
async function salesOp(s, u) {
  await repo.addProduct(u, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(u, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'F', body: 'عايز قميص', eventId: 'ev', externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(u, s.tenantId, inbound.conversationId);
  const grant = await q(s, "select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", [ch.channel.id]);
  const op = await q(s, 'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r', [assist.quote.id, grant.id, grant.revision, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  return { ch: ch.channel.id, op };
}
async function webhook(channelId, secret, phoneNumberId, mid) {
  const payload = { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId },
    statuses: [{ id: mid, status: 'delivered', timestamp: '1764000000', recipient_id: DEST.replace(/^\+/, '') }] } }] }] };
  const raw = JSON.stringify(payload);
  const res = await fetch(`http://127.0.0.1:${appPort}/webhooks/meta/${channelId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex') }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function pubScene() {
  const { s } = await user();
  const grant = await q(s, "select create_local_cost_grant('ig-acc','content-publish','ig:900111222','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", []);
  const hash = (await pools.adminPool.query("select encode(digest('env'||$1,'sha256'),'hex') h", ['i' + n])).rows[0].h;
  const rs = await q(s, 'select reserve_local_cost($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [grant.id, grant.revision, 'publish:i' + n, hash, 'USD', 6, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  return { s, grant, rs };
}
const fakeClient = (log, slow = 0) => ({
  checkPublishingLimit: () => Promise.resolve({ state: 'known', quotaUsage: 0, quotaTotal: 25, retrySafe: false }),
  createContainer: async () => { log.push('create'); if (slow) await new Promise((r) => setTimeout(r, slow)); return { state: 'accepted', containerId: '9001001', retrySafe: false }; },
  getContainerStatus: () => Promise.resolve({ state: 'ready', containerId: '9001001', retrySafe: false }),
  publishContainer: () => { log.push('publish'); return Promise.resolve({ state: 'accepted', publishId: '9001002', retrySafe: false }); },
});
const pubRun = (x, client) => publishLocalContent({ query: (sql, args) => q(x.s, sql, args), grantId: x.grant.id, grantRevision: x.grant.revision, reservationId: x.rs.id, igUserId: '900111222', imageUrl: 'https://media.example.test/p.jpg', caption: 'x', client });

test('البوابة تفشل مغلقًا origin-unresolved لعملية بلا أصل محسوم', async () => {
  const { s, u } = await user();
  const { op } = await salesOp(s, u);
  await pools.adminPool.query('update outbound_ledger set channel_origin=null where id=$1', [op.outboundId]);
  const g = await q(s, 'select dispatch_gate_local($1) as r', [op.id]);
  assert.equal(g.eligible, false);
  assert.ok(g.reasons.includes('origin-unresolved'));
});

test('إعادة ضبط القناة لصفحة أخرى: إيصال العملية القديمة يُحجر channel-origin-mismatch', async () => {
  const { s, u } = await user();
  const ch = await repo.createChannel(u, s.tenantId, { name: 'صفحة' });
  await repo.setChannelMetaConfig(u, s.tenantId, ch.channel.id, { phoneNumberId: '111000111', verifyToken: 'verify-token-pg-one', appSecret: SECRET });
  const p = await q(s, 'select prepare_outbound($1,$2,$3) as r', ['rcfg', DEST, { text: 'x' }]);
  const c = await q(s, 'select claim_outbound_local($1) as r', [p.id]);
  await q(s, 'select record_outbound_local($1,$2,$3,$4,$5) as r', [p.id, c.leaseToken, c.generation, 'accepted', 'wamid.rcfg.1']);
  await q(s, 'select bind_outbound_channel($1,$2) as r', [p.id, ch.channel.id]);
  // نفس القناة، صفحة أخرى الآن
  await repo.setChannelMetaConfig(u, s.tenantId, ch.channel.id, { phoneNumberId: '999000999', verifyToken: 'verify-token-pg-two', appSecret: SECRET });
  const w = await webhook(ch.channel.id, SECRET, '999000999', 'wamid.rcfg.1');
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'held', JSON.stringify(w.body));
  assert.equal(st.reason, 'channel-origin-mismatch');
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1', [p.id])).rows[0].state, 'accepted');
});

test('التزامن: عاملان على الحجز نفسه — إنشاء واحد فقط يصل المزوّد والآخر dispatch-in-flight', async () => {
  const x = await pubScene();
  const log = [];
  const [r1, r2] = await Promise.all([pubRun(x, fakeClient(log, 60)), pubRun(x, fakeClient(log))]);
  const results = [r1, r2];
  const ok = results.filter((r) => r.dispatched);
  const blocked = results.filter((r) => !r.dispatched && r.stage === 'gate' && r.reasons?.includes('dispatch-in-flight'));
  assert.equal(ok.length, 1, JSON.stringify(results));
  assert.equal(blocked.length, 1, JSON.stringify(results));
  assert.deepEqual(log, ['create', 'publish'], 'نداء واحد لكل خطوة مزوّد');
});

test('انهيار بعد الادعاء: الحجز المدّعى يوقف أي عامل لاحق — تسوية لا إعادة نشر', async () => {
  const x = await pubScene();
  const claim = await q(x.s, 'select publish_gate_local($1,$2,$3,$4) as r', [x.grant.id, x.grant.revision, x.rs.id, true]);
  assert.equal(claim.eligible, true);
  // «انهيار»: لا نداء مزوّد ولا تسوية — الحجز يبقى مدّعى
  const log = [];
  const r = await pubRun(x, fakeClient(log));
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'gate');
  assert.ok(r.reasons.includes('dispatch-in-flight'));
  assert.deepEqual(log, [], 'لا نداء مزوّد بعد الانهيار المدّعى');
});

test('إعادة بعد نتيجة مجهولة: البوابة توقف outcome-uncertain بلا نداء مكرر', async () => {
  const x = await pubScene();
  const failing = { ...fakeClient([]), createContainer: () => Promise.resolve({ state: 'unknown', retrySafe: false }) };
  const first = await pubRun(x, failing);
  assert.equal(first.outcome, 'unknown');
  const log = [];
  const second = await pubRun(x, fakeClient(log));
  assert.equal(second.dispatched, false);
  assert.equal(second.stage, 'reconciling', 'العملية الغامضة تسوَّى ولا تُعاد');
  assert.deepEqual(log, [], 'لا إعادة إنشاء حاوية بعد المجهول');
});
