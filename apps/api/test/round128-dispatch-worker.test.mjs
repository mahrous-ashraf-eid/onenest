import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 128 (P3): حلقة عامل الإرسال المحلي — بوابة → استئجار → إعادة بوابة →
// نداء مزوّد وهمي → تسجيل → تسوية، بلا قفل SQL عبر الشبكة. تغطي مجموعتي
// dispatch-readiness 1-2: الإلغاء/تغيّر المراجعة بين الإدراج والنداء، الإعادة،
// والمجهول لا يحرّر الميزانية. كل النتائج تمرين محلي موسوم؛ sendAuthorized=false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.PG_PORT = '5524';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { sendServiceText } = await import('../src/providers/whatsapp-client.mjs');
const { dispatchLocalOperation } = await import('../src/workers/local-dispatch.mjs');

let pools, repo, fake, fakePort, n = 0;
const PROVIDER_TOKEN = 'fixture-provider-token';
let fakeSeq = 0;
const fakeLog = { requests: [] };

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const m = req.url.match(/^\/v\d+\.0\/(\d+)\/messages$/);
      if (req.method === 'POST' && m) {
        if (req.headers.authorization !== `Bearer ${PROVIDER_TOKEN}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 131000, message: 'bad token' } }));
        }
        fakeLog.requests.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [], messages: [{ id: `wamid.disp.${++fakeSeq}` }] }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(async () => { await new Promise((r) => fake.close(r)); await pools.stop(); });

const q = (s, sql, args = []) => withCtx(pools.appPool, s.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function scene() {
  const s = await repo.signup({ email: `disp${++n}@x.test`, password: 'test-only-password', businessName: 'Disp' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-event', externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  const grant = await q(s, "select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", [ch.channel.id]);
  return { s, quote: assist.quote, grant, ch };
}
const prep = (x) => q(x.s, 'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r', [x.quote.id, x.grant.id, x.grant.revision, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
const worker = (s, operationId, sendFn) => dispatchLocalOperation({ query: (sql, args) => q(s, sql, args), operationId, sendFn });
const providerSend = () => ({ destination, text, callbackId }) =>
  sendServiceText({ baseUrl: `http://127.0.0.1:${fakePort}`, phoneNumberId: '555000111', token: PROVIDER_TOKEN, recipient: destination, text, callbackId });

test('المسار الكامل: بوابتان ثم نداء وهمي مقبول — تسجيل accepted والحجز يبقى محتجزًا بلا دليل فوترة', async () => {
  const x = await scene(); const op = await prep(x);
  const r = await worker(x.s, op.id, providerSend());
  assert.equal(r.dispatched, true, JSON.stringify(r));
  assert.equal(r.outcome, 'accepted');
  assert.equal(r.outboundState, 'accepted');
  assert.equal(r.settled, null);
  assert.equal(r.sendAuthorized, false);
  const sent = fakeLog.requests.at(-1);
  const info = await q(x.s, 'select dispatch_info_local($1) as r', [op.id]);
  assert.equal(sent.to, '+201012345678');
  assert.equal(sent.biz_opaque_callback_data, info.operationKey);
  const g = (await pools.adminPool.query('select reserved, spent from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '30');
  assert.equal(g.spent, '0');
  const ev = (await pools.adminPool.query("select count(*)::int c from local_cost_events where tenant_id=$1 and event='dispatch-gate-passed'", [x.s.tenantId])).rows[0];
  assert.equal(ev.c, 2, 'البوابة اجتازت مرتين: قبل الاستئجار وبعده');
});

test('رفض المزوّد 4xx: تسجيل rejected وتحرير الحجز بلا كلفة — الميزانية تعود كاملة', async () => {
  const x = await scene(); const op = await prep(x);
  const r = await worker(x.s, op.id, () => sendServiceText({ baseUrl: `http://127.0.0.1:${fakePort}`, phoneNumberId: '555000111', token: 'wrong', recipient: '+201012345678', text: 'x', callbackId: 'k' }));
  assert.equal(r.dispatched, true);
  assert.equal(r.outcome, 'rejected');
  assert.equal(r.settled, 'released');
  const g = (await pools.adminPool.query('select reserved, spent, stopped from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '0');
  assert.equal(g.spent, '0');
  assert.equal(g.stopped, false);
  const rs = (await pools.adminPool.query('select state, settlement_kind, actual from local_cost_reservations where id=$1', [op.reservationId])).rows[0];
  assert.equal(rs.state, 'released');
  assert.equal(rs.settlement_kind, 'no-charge');
  assert.equal(rs.actual, '0');
});

test('انقطاع النقل: تسجيل unknown والحجز محتجز موسوم عدم اليقين؛ ادعاء لاحق بلا كلفة يُرفض', async () => {
  const x = await scene(); const op = await prep(x);
  const r = await worker(x.s, op.id, () => sendServiceText({ baseUrl: 'http://127.0.0.1:1', phoneNumberId: '555000111', token: PROVIDER_TOKEN, recipient: '+201012345678', text: 'x', callbackId: 'k', timeoutMs: 800 }));
  assert.equal(r.dispatched, true);
  assert.equal(r.outcome, 'unknown');
  assert.equal(r.settled, 'held');
  const rs = (await pools.adminPool.query('select state, outcome_uncertain from local_cost_reservations where id=$1', [op.reservationId])).rows[0];
  assert.equal(rs.state, 'held');
  assert.equal(rs.outcome_uncertain, true);
  const g = (await pools.adminPool.query('select reserved from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '30', 'المجهول لا يحرّر الميزانية');
  const late = await q(x.s, 'select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [op.reservationId, 'settle:late:nocharge', 'no-charge', 0, 'USD', 6]);
  assert.equal(late.error, 'reconciliation-required');
});

test('إلغاء المنحة بين الاستئجار والنداء: إعادة البوابة توقف، لا نداء إطلاقًا، العملية unknown والحجز محتجز', async () => {
  const x = await scene(); const op = await prep(x);
  let calls = 0;
  const sendFn = () => { calls++; return Promise.resolve({ state: 'accepted', providerMessageId: 'wamid.never.1' }); };
  const info = await q(x.s, 'select dispatch_info_local($1) as r', [op.id]);
  // محاكاة التزامن: استئجار ثم إلغاء قبل أن يصل العامل إلى إعادة البوابة
  const claim = await q(x.s, 'select claim_outbound_local($1) as r', [info.outboundId]);
  assert.equal(claim.claimed, true);
  await q(x.s, 'select revoke_local_cost_grant($1) as r', [x.grant.id]);
  // استكمال خطوات العامل يدويًا من نقطة الاستئجار (العامل الكامل يبدأ بالبوابة التي
  // كانت ستفشل الآن؛ هنا نثبت أن إعادة البوابة برمز الاستئجار تكشف الإلغاء)
  const gate2 = await q(x.s, 'select dispatch_gate_local($1,$2) as r', [op.id, claim.leaseToken]);
  assert.equal(gate2.eligible, false);
  assert.ok(gate2.reasons.includes('grant-revoked'));
  const cancel = await q(x.s, 'select cancel_outbound($1) as r', [info.outboundId]);
  assert.equal(cancel.state, 'unknown');
  assert.equal(calls, 0, 'لا نداء للمزوّد في مسار الإلغاء');
  const g = (await pools.adminPool.query('select reserved from local_cost_grants where id=$1', [x.grant.id])).rows[0];
  assert.equal(g.reserved, '30', 'الإلغاء أثناء الطيران يحتفظ بالحجز للتسوية');
});

test('إلغاء المنحة قبل الإرسال: البوابة الأولى توقف بلا استئجار ولا نداء', async () => {
  const x = await scene(); const op = await prep(x);
  await q(x.s, 'select revoke_local_cost_grant($1) as r', [x.grant.id]);
  let calls = 0;
  const r = await worker(x.s, op.id, () => { calls++; return Promise.resolve({ state: 'accepted', providerMessageId: 'w' }); });
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'gate');
  assert.ok(r.reasons.includes('grant-revoked'));
  assert.equal(calls, 0);
  const o = (await pools.adminPool.query('select state from outbound_ledger where id=$1', [op.outboundId])).rows[0];
  assert.equal(o.state, 'prepared', 'لا استئجار عند فشل البوابة الأولى');
});

test('الإعادة بعد نجاح: البوابة ترفض (ليست prepared) ولا نداء مكرر ولا تسوية مكررة', async () => {
  const x = await scene(); const op = await prep(x);
  const first = await worker(x.s, op.id, providerSend());
  assert.equal(first.outcome, 'accepted');
  const callsBefore = fakeLog.requests.length;
  const second = await worker(x.s, op.id, providerSend());
  assert.equal(second.dispatched, false);
  assert.equal(second.stage, 'gate');
  assert.ok(second.reasons.includes('outbound-not-prepared'));
  assert.equal(fakeLog.requests.length, callsBefore, 'لا نداء ثانٍ للمزوّد');
  const o = (await pools.adminPool.query('select state from outbound_ledger where id=$1', [op.outboundId])).rows[0];
  assert.equal(o.state, 'accepted');
});

test('بوابة الاستئجار: عملية مستأجرة من آخر (بلا رمزنا) تفشل outbound-not-prepared؛ حامل الرمز يمر', async () => {
  const x = await scene(); const op = await prep(x);
  const info = await q(x.s, 'select dispatch_info_local($1) as r', [op.id]);
  const claim = await q(x.s, 'select claim_outbound_local($1) as r', [info.outboundId]);
  const stranger = await q(x.s, 'select dispatch_gate_local($1) as r', [op.id]);
  assert.equal(stranger.eligible, false);
  assert.ok(stranger.reasons.includes('outbound-not-prepared'));
  const holder = await q(x.s, 'select dispatch_gate_local($1,$2) as r', [op.id, claim.leaseToken]);
  assert.equal(holder.eligible, true, JSON.stringify(holder));
  const wrong = await q(x.s, 'select dispatch_gate_local($1,$2) as r', [op.id, 'deadbeef']);
  assert.equal(wrong.eligible, false);
});

test('تغيّر مراجعة المنحة بين الإدراج والإرسال: البوابة تسمّي grant-revision-changed', async () => {
  const x = await scene(); const op = await prep(x);
  await q(x.s, 'select revoke_local_cost_grant($1) as r', [x.grant.id]); // الإلغاء يرفع المراجعة
  await pools.adminPool.query('update local_cost_grants set revoked=false where id=$1', [x.grant.id]);
  const r = await worker(x.s, op.id, () => Promise.resolve({ state: 'accepted', providerMessageId: 'w' }));
  assert.equal(r.dispatched, false);
  assert.equal(r.stage, 'gate');
  assert.ok(r.reasons.includes('grant-revision-changed'));
});
