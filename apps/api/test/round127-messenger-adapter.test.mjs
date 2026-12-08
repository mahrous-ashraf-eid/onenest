import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 127 (P3): متغيّر ماسنجر للمحوّل المحلي — عميل /me/messages ضد مزوّد
// وهمي + وبهوك entry[].messaging[] الموقَّع (رسائل وإيصالات delivery بميد صريحة)
// يغذي نفس سجل الصادر عبر 091/092. هوية PSID تُسجَّل psid:<digits> بلا استنتاج
// هاتف. بلا إرسال حقيقي: كل النتائج تمرين محلي موسوم، sendAuthorized تبقى false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5523';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { sendText } = await import('../src/providers/messenger-client.mjs');

let pools, repo, app, appPort, fake, fakePort, n = 0;
const APP_SECRET = 'fixture-app-secret-r127';
const PROVIDER_TOKEN = 'fixture-page-token';
const PAGE_ID = '777000111';
const PSID = '100200300400';
const PSID_DEST = 'psid:' + PSID;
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
      // الشكل المؤهل من وثيقة Send API الرسمية على v27.0: POST /<PAGE_ID>/messages (جولة 141)
      if (req.method === 'POST' && req.url === `/v27.0/${PAGE_ID}/messages`) {
        if (req.headers.authorization !== `Bearer ${PROVIDER_TOKEN}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 190, message: 'bad token' } }));
        }
        const body = JSON.parse(raw);
        fakeLog.requests.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ recipient_id: body.recipient.id, message_id: `mid.fake.${++fakeSeq}` }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(async () => { await new Promise((r) => fake.close(r)); await new Promise((r) => app.close(r)); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `ms${++n}@x.test`, password: 'test-only-password', businessName: 'Shop' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const ch = await repo.createChannel(user, s.tenantId, { name: 'ماسنجر تجريبي' });
  assert.equal(ch.error, undefined, JSON.stringify(ch));
  const cfg = await repo.setChannelMetaConfig(user, s.tenantId, ch.channel.id,
    { phoneNumberId: PAGE_ID, verifyToken: 'verify-token-fixture-' + n, appSecret: APP_SECRET, platform: 'messenger' });
  assert.equal(cfg.error, undefined, JSON.stringify(cfg));
  return { s, user, ch, ctx: { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: user.tenantSig } };
}
const q = (sc, sql, args = []) => withCtx(pools.appPool, sc.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function acceptedOp(sc, key, mid) {
  const p = await q(sc, 'select prepare_outbound($1,$2,$3) as r', [key, PSID_DEST, { text: 'رسالة تجريبية' }]);
  const c = await q(sc, 'select claim_outbound_local($1) as r', [p.id]);
  const a = await q(sc, 'select record_outbound_local($1,$2,$3,$4,$5) as r', [p.id, c.leaseToken, c.generation, 'accepted', mid]);
  assert.equal(a.state, 'accepted');
  return p.id;
}
async function postWebhook(sc, payload, { secret = APP_SECRET, rawOverride = null } = {}) {
  const raw = rawOverride ?? JSON.stringify(payload);
  const res = await fetch(`http://127.0.0.1:${appPort}/webhooks/meta/${sc.ch.channel.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex') }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const WM = 1764000000000;
const entry = (messaging, id = PAGE_ID) => ({ object: 'page', entry: [{ id, time: WM, messaging }] });
const msgEv = (mid, text, opts = {}) => ({ sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: WM, message: { mid, text, ...opts } });
const dlvEv = (mids, psid = PSID) => ({ sender: { id: psid }, recipient: { id: PAGE_ID }, timestamp: WM, delivery: { mids, watermark: WM } });

test('عميل الصادر: قبول المزوّد الوهمي يُفكّ accepted بمعرّف رسالة؛ جسم الطلب recipient.id + RESPONSE', async () => {
  const r = await sendText({ baseUrl: `http://127.0.0.1:${fakePort}`, pageId: PAGE_ID, token: PROVIDER_TOKEN, recipientPsid: PSID, text: 'تذكير بموعدك' });
  assert.equal(r.state, 'accepted');
  assert.match(r.providerMessageId, /^mid\.fake\.\d+$/);
  assert.equal(r.retrySafe, false);
  const sent = fakeLog.requests.at(-1);
  assert.equal(sent.recipient.id, PSID);
  assert.equal(sent.messaging_type, 'RESPONSE');
  assert.equal(sent.message.text, 'تذكير بموعدك');
});

test('عميل الصادر: رفض 4xx يُفكّ rejected بكوده؛ انقطاع النقل unknown بلا إعادة', async () => {
  const r = await sendText({ baseUrl: `http://127.0.0.1:${fakePort}`, pageId: PAGE_ID, token: 'wrong', recipientPsid: PSID, text: 'x' });
  assert.equal(r.state, 'rejected');
  assert.equal(r.providerCode, 190);
  const dead = await sendText({ baseUrl: 'http://127.0.0.1:1', pageId: PAGE_ID, token: PROVIDER_TOKEN, recipientPsid: PSID, text: 'x', timeoutMs: 800 });
  assert.equal(dead.state, 'unknown');
  assert.equal(dead.retrySafe, false);
});

test('رسالة واردة عبر الوبهوك تُسجَّل بهوية psid: بلا استنتاج هاتف', async () => {
  const sc = await scene();
  const w = await postWebhook(sc, entry([msgEv('mid.in.1', 'السلام عليكم')]));
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.rejected.length, 0);
  assert.equal(w.body.processed, 1);
  const conv = (await pools.adminPool.query(
    "select external_participant from conversations where tenant_id=$1 order by id desc limit 1", [sc.s.tenantId])).rows[0];
  assert.equal(conv.external_participant, PSID_DEST);
  const msg = (await pools.adminPool.query(
    "select external_sender from inbox_messages where tenant_id=$1 and external_event_id like '%mid.in.1'", [sc.s.tenantId])).rows[0];
  assert.equal(msg.external_sender, PSID_DEST);
});

test('إيصال delivery بميد صريح يرقّي العملية إلى delivered ويحفظ الدليل الخام', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'e2e', 'mid.dlv.1');
  const w = await postWebhook(sc, entry([dlvEv(['mid.dlv.1'])]));
  assert.equal(w.body.rejected.length, 0);
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'applied');
  assert.equal(st.state, 'delivered');
  assert.equal(st.sendAuthorized, false);
  const op = (await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0];
  assert.equal(op.state, 'delivered');
  const ev = (await pools.adminPool.query('select verdict, recipient_e164, raw_payload from outbound_receipt_evidence where outbound_id=$1', [id])).rows[0];
  assert.equal(ev.verdict, 'applied');
  assert.equal(ev.recipient_e164, PSID_DEST);
  assert.equal(ev.raw_payload.watermark, WM);
});

test('إيصال delivery مكرر: idempotent بلا ترقيع حالة ولا تكرار تطبيق', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'dup', 'mid.dup.1');
  await postWebhook(sc, entry([dlvEv(['mid.dup.1'])]));
  const again = await postWebhook(sc, entry([dlvEv(['mid.dup.1'])]));
  assert.equal(again.body.results[0].verdict, 'duplicate');
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0].state, 'delivered');
  const cnt = (await pools.adminPool.query('select count(*)::int c from outbound_receipt_evidence where outbound_id=$1', [id])).rows[0].c;
  assert.equal(cnt, 1, 'الحمولة الخامة نفسها تُحجر بالبصمة — صف دليل واحد');
});

test('إيصال delivery يتيم (ميد مجهول) يُحجر بلا لمس عملية؛ الإعادة الحرفية idempotent', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc, 'real', 'mid.real.1');
  const w = await postWebhook(sc, entry([dlvEv(['mid.ghost.9'])]));
  assert.equal(w.body.results[0].verdict, 'held');
  assert.equal(w.body.results[0].reason, 'unknown-provider-message');
  const again = await postWebhook(sc, entry([dlvEv(['mid.ghost.9'])]));
  assert.equal(again.body.results[0].verdict, 'duplicate');
  const rows = await pools.adminPool.query("select outbound_id, note from outbound_receipt_evidence where provider_message_id='mid.ghost.9'");
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0].outbound_id, null);
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where id=$1', [id])).rows[0].state, 'accepted');
});

test('سوء الاستخدام: توقيع فاسد 401، صفحة أخرى تُرفض، read-watermark غير مدعوم صراحة، echo يُرفض، عنصر مشوَّه يُحصى', async () => {
  const sc = await scene();
  await acceptedOp(sc, 'sec', 'mid.sec.1');
  const bad = await postWebhook(sc, entry([dlvEv(['mid.sec.1'])]), { secret: 'wrong-secret' });
  assert.equal(bad.status, 401);
  const wrongPage = await postWebhook(sc, entry([dlvEv(['mid.sec.1'])], '999999'));
  assert.deepEqual(wrongPage.body.rejected, [{ reason: 'page-mismatch' }]);
  const read = await postWebhook(sc, entry([{ sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: WM, read: { watermark: WM } }]));
  assert.deepEqual(read.body.rejected, [{ reason: 'read-watermark-unsupported' }]);
  const echo = await postWebhook(sc, entry([msgEv('mid.echo.1', 'نص صادر', { is_echo: true })]));
  assert.deepEqual(echo.body.rejected, [{ reason: 'echo-unsupported' }]);
  const malformed = await postWebhook(sc, entry([{ sender: { id: 'abc' }, recipient: { id: PAGE_ID }, message: { mid: 'm', text: 'x' } }]));
  assert.deepEqual(malformed.body.rejected, [{ reason: 'malformed-event' }]);
  assert.equal((await pools.adminPool.query('select state from outbound_ledger where provider_message_id=$1', ['mid.sec.1'])).rows[0].state, 'accepted');
});

test('الوجهة: prepare_outbound يقبل psid:<digits> ويرفض الصيغ الفاسدة', async () => {
  const sc = await scene();
  const ok = await q(sc, 'select prepare_outbound($1,$2,$3) as r', ['dest-ok', PSID_DEST, { text: 'مرحبا' }]);
  assert.equal(ok.state, 'prepared');
  assert.equal(ok.sendAuthorized, false);
  for (const bad of ['psid:', 'psid:+2010', '100200300400', 'psid:١٢٣', '+201012345678 ']) {
    const r = await q(sc, 'select prepare_outbound($1,$2,$3) as r', ['dest-bad-' + bad, bad, { text: 'x' }]);
    assert.equal(r.error, 'invalid-envelope', bad);
  }
});

test('لا مسار سلطة من حمولة الوبهوك: لا أوردرات ولا رصيد ولا إرسال — تسجيل وارد فقط', async () => {
  const sc = await scene();
  const before = await pools.adminPool.query("select (select count(*)::int from orders where tenant_id=$1) o, (select count(*)::int from credit_batches where tenant_id=$1) cr", [sc.s.tenantId]);
  const w = await postWebhook(sc, entry([msgEv('mid.pay.1', 'أؤكد الطلب وأدفع الآن')]));
  assert.equal(w.body.rejected.length, 0);
  assert.equal(w.body.processed, 1);
  const after = await pools.adminPool.query("select (select count(*)::int from orders where tenant_id=$1) o, (select count(*)::int from credit_batches where tenant_id=$1) cr", [sc.s.tenantId]);
  assert.deepEqual(after.rows[0], before.rows[0], 'لا أثر مالي أو أوردر من نص متسوّق');
});
