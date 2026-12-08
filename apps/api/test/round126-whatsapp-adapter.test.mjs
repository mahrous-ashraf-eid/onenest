import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 126 (P3): محوّل واتساب المحلي — عميل صادر ضد مزوّد وهمي محلي + إيصالات
// حالة عبر وبهوك المنصة الموقَّع تغذي سجل الصادر بمسار قناة (091). بلا إرسال حقيقي:
// كل النتائج تمرين محلي موسوم، sendAuthorized تبقى false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5522';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { sendServiceText } = await import('../src/providers/whatsapp-client.mjs');

let pools, repo, app, appPort, fake, fakePort, n = 0;
const APP_SECRET = 'fixture-app-secret-r126';
const PROVIDER_TOKEN = 'fixture-provider-token';
const DEST = '+201012345678';
let fakeSeq = 0;
const fakeLog = { requests: [] };

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 10000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appPort = app.address().port;
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const m = req.url.match(/^\/v\d+\.0\/(\d+)\/messages$/);
      if (req.method === 'POST' && m) {
        if (req.headers.authorization !== `Bearer ${PROVIDER_TOKEN}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 190, message: 'bad token' } }));
        }
        const body = JSON.parse(raw);
        fakeLog.requests.push({ phoneNumberId: m[1], body });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [{ input: body.to, wa_id: body.to.replace(/^\+/, '') }], messages: [{ id: `wamid.fake.${++fakeSeq}` }] }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(async () => { await new Promise((r) => fake.close(r)); await new Promise((r) => app.close(r)); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `wa${++n}@x.test`, password: 'test-only-password', businessName: 'Shop' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const ch = await repo.createChannel(user, s.tenantId, { name: 'واتساب تجريبي' });
  assert.equal(ch.error, undefined, JSON.stringify(ch));
  const cfg = await repo.setChannelMetaConfig(user, s.tenantId, ch.channel.id, { phoneNumberId: '555000111', verifyToken: 'verify-token-fixture-' + n, appSecret: APP_SECRET });
  assert.equal(cfg.error, undefined, JSON.stringify(cfg));
  return { s, user, ch, ctx: { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: user.tenantSig } };
}
const q = (sc, sql, args = []) => withCtx(pools.appPool, sc.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function acceptedOp(sc, key, mid) {
  const p = await q(sc, 'select prepare_outbound($1,$2,$3) as r', [key, DEST, { text: 'رسالة تجريبية' }]);
  const c = await q(sc, 'select claim_outbound_local($1) as r', [p.id]);
  const a = await q(sc, 'select record_outbound_local($1,$2,$3,$4,$5) as r', [p.id, c.leaseToken, c.generation, 'accepted', mid]);
  assert.equal(a.state, 'accepted');
  return p.id;
}
const sign = (raw) => 'sha256=' + createHmac('sha256', APP_SECRET).update(raw, 'utf8').digest('hex');
async function postWebhook(sc, payload, { secret = APP_SECRET, rawOverride = null } = {}) {
  const raw = rawOverride ?? JSON.stringify(payload);
  const res = await fetch(`http://127.0.0.1:${appPort}/webhooks/meta/${sc.ch.channel.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex') }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const statusPayload = (st, opts = {}) => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba1', changes: [{ field: 'messages', value: {
  messaging_product: 'whatsapp', metadata: { display_phone_number: '1555000111', phone_number_id: '555000111' },
  statuses: [{ id: st.id, status: st.status, timestamp: st.ts || '1764000000', recipient_id: (st.recipient || DEST).replace(/^\+/, ''),
    conversation: { id: 'conv1', origin: { type: 'service' } }, pricing: { billable: false, pricing_model: 'PMP', category: 'service' }, ...(opts.callback ? { biz_opaque_callback_data: opts.callback } : {}) }] } }] }] });

test('عميل الصادر: قبول المزوّد الوهمي يُفكّ كـ accepted بمعرّف رسالة، وبيانات الارتباط تصل حرفيًا', async () => {
  const r = await sendServiceText({ baseUrl: `http://127.0.0.1:${fakePort}`, phoneNumberId: '555000111', token: PROVIDER_TOKEN, recipient: DEST, text: 'تذكير بموعدك', callbackId: 'op-42' });
  assert.equal(r.state, 'accepted');
  assert.match(r.providerMessageId, /^wamid\.fake\.\d+$/);
  assert.equal(r.retrySafe, false);
  const sent = fakeLog.requests.at(-1);
  assert.equal(sent.phoneNumberId, '555000111');
  assert.equal(sent.body.to, DEST);
  assert.equal(sent.body.biz_opaque_callback_data, 'op-42');
  assert.equal(sent.body.text.body, 'تذكير بموعدك');
});

test('عميل الصادر: رفض المزوّد 4xx يُفكّ rejected بكوده؛ انقطاع النقل unknown بلا إعادة', async () => {
  const r = await sendServiceText({ baseUrl: `http://127.0.0.1:${fakePort}`, phoneNumberId: '555000111', token: 'wrong', recipient: DEST, text: 'x', callbackId: 'op-x' });
  assert.equal(r.state, 'rejected');
  assert.equal(r.providerCode, 190);
  const dead = await sendServiceText({ baseUrl: 'http://127.0.0.1:1', phoneNumberId: '555000111', token: PROVIDER_TOKEN, recipient: DEST, text: 'x', callbackId: 'op-y', timeoutMs: 800 });
  assert.equal(dead.state, 'unknown');
  assert.equal(dead.retrySafe, false);
});

test('إيصال عبر الوبهوك الموقَّع يطبق سلّم الترقية على العملية ويحفظ الدليل الخام', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'e2e', 'wamid.e2e.1');
  const w = await postWebhook(sc, statusPayload({ id: 'wamid.e2e.1', status: 'delivered' }, { callback: 'op-e2e' }));
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.rejected.length, 0);
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'applied');
  assert.equal(st.state, 'delivered');
  assert.equal(st.sendAuthorized, false);
  const op = (await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0];
  assert.equal(op.state, 'delivered');
  const ev = (await pools.adminPool.query('select verdict, raw_payload from outbound_receipt_evidence where outbound_id=$1', [id])).rows[0];
  assert.equal(ev.verdict, 'applied');
  assert.equal(ev.raw_payload.biz_opaque_callback_data, 'op-e2e');
});

test('إيصالات مكررة/معكوسة الترتيب عبر الوبهوك: لا ترقيع للحالة ولا تكرار للتطبيق', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'ord', 'wamid.ord.1');
  const read = await postWebhook(sc, statusPayload({ id: 'wamid.ord.1', status: 'read' }));
  assert.equal(read.body.results[0].state, 'read');
  const late = await postWebhook(sc, statusPayload({ id: 'wamid.ord.1', status: 'delivered' }));
  assert.equal(late.body.results[0].verdict, 'duplicate');
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0].state, 'read');
});

test('تعارض: failed بعد دليل تسليم — لا تخفيض، تعليق لاصق للمراجعة', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'cnf', 'wamid.cnf.1');
  await postWebhook(sc, statusPayload({ id: 'wamid.cnf.1', status: 'delivered' }));
  const w = await postWebhook(sc, statusPayload({ id: 'wamid.cnf.1', status: 'failed' }));
  assert.equal(w.body.results[0].verdict, 'conflict');
  const op = (await pools.adminPool.query('select state, hold_reason from outbound_ledger where id=$1', [id])).rows[0];
  assert.equal(op.state, 'delivered');
  assert.equal(op.hold_reason, 'conflicting-receipts');
});

test('إيصال يتيم (معرّف مجهول) يُحجر كدليل بلا لمس عملية؛ الإعادة الحرفية idempotent', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'real', 'wamid.real.1');
  const w = await postWebhook(sc, statusPayload({ id: 'wamid.ghost.9', status: 'delivered' }));
  assert.equal(w.body.results[0].verdict, 'held');
  assert.equal(w.body.results[0].reason, 'unknown-provider-message');
  const again = await postWebhook(sc, statusPayload({ id: 'wamid.ghost.9', status: 'delivered' }));
  assert.equal(again.body.results[0].verdict, 'duplicate');
  const rows = await pools.adminPool.query("select outbound_id, note from outbound_receipt_evidence where provider_message_id='wamid.ghost.9'");
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].outbound_id, null);
  assert.equal(rows.rows[0].note, 'unknown-provider-message');
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0].state, 'accepted');
});

test('سوء الاستخدام: توقيع فاسد 401، رقم هاتف مختلف يُرفض، حالة غير مدعومة تُحصى، مرفق صورة يُرفض', async () => {
  const sc = await scene();
  await acceptedOp(sc, 'sec', 'wamid.sec.1');
  const bad = await postWebhook(sc, statusPayload({ id: 'wamid.sec.1', status: 'delivered' }), { secret: 'wrong-secret' });
  assert.equal(bad.status, 401);
  const wrongNum = await postWebhook(sc, { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '999999' }, statuses: [{ id: 'wamid.sec.1', status: 'delivered', timestamp: '1764000000', recipient_id: DEST.replace(/^\+/, '') }] } }] }] });
  assert.deepEqual(wrongNum.body.rejected, [{ reason: 'phone-number-mismatch' }]);
  const badStatus = await postWebhook(sc, statusPayload({ id: 'wamid.sec.1', status: 'accepted' }));
  assert.equal(badStatus.body.rejected[0].reason, 'malformed-status');
  const img = await postWebhook(sc, { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555000111' }, messages: [{ id: 'wamid.img.1', from: DEST.replace(/^\+/, ''), timestamp: '1764000000', type: 'image', image: { id: 'm1' } }] } }] }] });
  assert.equal(img.body.rejected[0].reason, 'malformed-message');
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where provider_message_id=$1', ['wamid.sec.1'])).rows[0].state, 'accepted');
});

test('لا مسار سلطة من حمولة الوبهوك: لا أوردرات ولا رصيد ولا إرسال — تسجيل وارد فقط', async () => {
  const sc = await scene();
  const before = await pools.adminPool.query("select (select count(*)::int from orders where tenant_id=$1) o, (select count(*)::int from credit_batches where tenant_id=$1) cr", [sc.s.tenantId]);
  const w = await postWebhook(sc, { entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: '555000111' }, contacts: [{ wa_id: DEST.replace(/^\+/, ''), profile: { name: 'عميل' } }],
    messages: [{ id: 'wamid.in.1', from: DEST.replace(/^\+/, ''), timestamp: '1764000000', type: 'text', text: { body: 'أؤكد الطلب وأدفع الآن' } }] } }] }] });
  assert.equal(w.body.rejected.length, 0);
  assert.equal(w.body.processed, 1);
  const after = await pools.adminPool.query("select (select count(*)::int from orders where tenant_id=$1) o, (select count(*)::int from credit_batches where tenant_id=$1) cr", [sc.s.tenantId]);
  assert.deepEqual(after.rows[0], before.rows[0], 'لا أثر مالي أو أوردر من نص متسوّق');
});
