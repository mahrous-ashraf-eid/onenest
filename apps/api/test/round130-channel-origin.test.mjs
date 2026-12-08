import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 130 (مراجعة 128): أصل القناة/الصفحة لسجل الصادر — إيصال قناة B الموقَّع
// لا يمس عملية قناة A ولو تطابق MID/المستلم. الربط لمرة واحدة وغير قابل للتغيير؛
// العملية غير المربوطة تبقى على فرادة MID داخل المستأجر (قيد موثق صراحة).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5526';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, app, appPort, n = 0;
const DEST = '+201012345678';
const SECRET_A = 'fixture-secret-chan-a-1';
const SECRET_B = 'fixture-secret-chan-b-1';

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 10000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appPort = app.address().port;
});
after(async () => { await new Promise((r) => app.close(r)); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `org${++n}@x.test`, password: 'test-only-password', businessName: 'Org' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  const cha = await repo.createChannel(user, s.tenantId, { name: 'قناة أ' });
  const chb = await repo.createChannel(user, s.tenantId, { name: 'قناة ب' });
  await repo.setChannelMetaConfig(user, s.tenantId, cha.channel.id, { phoneNumberId: '111000111', verifyToken: 'verify-token-a-fixture', appSecret: SECRET_A });
  await repo.setChannelMetaConfig(user, s.tenantId, chb.channel.id, { phoneNumberId: '222000222', verifyToken: 'verify-token-b-fixture', appSecret: SECRET_B });
  return { s, cha: cha.channel.id, chb: chb.channel.id };
}
const q = (sc, sql, args = []) => withCtx(pools.appPool, sc.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function acceptedOp(sc, key, mid) {
  const p = await q(sc, 'select prepare_outbound($1,$2,$3) as r', [key, DEST, { text: 'رسالة' }]);
  const c = await q(sc, 'select claim_outbound_local($1) as r', [p.id]);
  await q(sc, 'select record_outbound_local($1,$2,$3,$4,$5) as r', [p.id, c.leaseToken, c.generation, 'accepted', mid]);
  return p.id;
}
async function webhook(sc, channelId, secret, phoneNumberId, mid) {
  const payload = { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId },
    statuses: [{ id: mid, status: 'delivered', timestamp: '1764000000', recipient_id: DEST.replace(/^\+/, '') }] } }] }] };
  const raw = JSON.stringify(payload);
  const res = await fetch(`http://127.0.0.1:${appPort}/webhooks/meta/${channelId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex') }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const opState = (id) => pools.adminPool.query('select state from outbound_ledger where id=$1', [id]).then((r) => r.rows[0].state);

test('إيصال قناة ب لعملية قناة أ: held channel-origin-mismatch بلا مساس بالعملية', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc.s, 'cross', 'wamid.cross.1');
  const b = await q(sc.s, 'select bind_outbound_channel($1,$2) as r', [id, sc.cha]);
  assert.equal(b.channelOrigin, sc.cha);
  const w = await webhook(sc.s, sc.chb, SECRET_B, '222000222', 'wamid.cross.1');
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'held');
  assert.equal(st.reason, 'channel-origin-mismatch');
  assert.equal(await opState(id), 'accepted', 'العملية لم تُمَس');
  const ev = (await pools.adminPool.query("select verdict, note from outbound_receipt_evidence where provider_message_id='wamid.cross.1'")).rows[0];
  assert.equal(ev.verdict, 'held');
  assert.equal(ev.note, 'channel-origin-mismatch');
});

test('إيصال قناة الأصل نفسها يطبَّق طبيعيًا', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc.s, 'same', 'wamid.same.1');
  await q(sc.s, 'select bind_outbound_channel($1,$2) as r', [id, sc.cha]);
  const w = await webhook(sc.s, sc.cha, SECRET_A, '111000111', 'wamid.same.1');
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'applied');
  assert.equal(await opState(id), 'delivered');
});

test('الربط لمرة واحدة: قناة مختلفة origin-immutable، ونفس القناة duplicate', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc.s, 'immu', 'wamid.immu.1');
  await q(sc.s, 'select bind_outbound_channel($1,$2) as r', [id, sc.cha]);
  const other = await q(sc.s, 'select bind_outbound_channel($1,$2) as r', [id, sc.chb]);
  assert.equal(other.error, 'origin-immutable');
  const same = await q(sc.s, 'select bind_outbound_channel($1,$2) as r', [id, sc.cha]);
  assert.equal(same.duplicate, true);
});

test('عملية غير مربوطة: الإيصال عبر أي قناة يطبَّق — فرادة MID داخل المستأجر (قيد موثق)', async () => {
  const sc = await scene();
  const id = await acceptedOp(sc.s, 'unbound', 'wamid.unbound.1');
  const w = await webhook(sc.s, sc.chb, SECRET_B, '222000222', 'wamid.unbound.1');
  const st = w.body.results.find((x) => x.kind === 'status');
  assert.equal(st.verdict, 'applied', 'القيد الموثق: بلا أصل مربوط يعتمد الارتباط على فرادة MID');
  assert.equal(await opState(id), 'delivered');
});

test('مسار المبيعات المحلي يربط القناة تلقائيًا عند الإعداد', async () => {
  const s = await repo.signup({ email: `org${++n}@x.test`, password: 'test-only-password', businessName: 'Org' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'F', body: 'عايز قميص', eventId: 'ev', externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  const grant = await q(s, "select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", [ch.channel.id]);
  const op = await q(s, 'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r', [assist.quote.id, grant.id, grant.revision, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
  assert.ok(op.outboundId, JSON.stringify(op));
  const row = (await pools.adminPool.query('select channel_origin from outbound_ledger where id=$1', [op.outboundId])).rows[0];
  assert.equal(row.channel_origin, ch.channel.id, 'الإعداد يربط قناة الأصل تلقائيًا');
});
