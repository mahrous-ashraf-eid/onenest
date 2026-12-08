import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 134 (P5): صندوق وارد ويبهوك المتاجر — HMAC على الجسم الخام، تخزين
// متين بحكم (applied/duplicate/quarantined)، حجز الأحداث غير المطابقة، وعزل
// المستأجرين. لا حدث مخزَّن يلمس منتجًا أو أوردرًا أو مخزونًا في هذه الشريحة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac,randomBytes } from 'node:crypto';
import net from 'node:net';
import{rm,access}from'node:fs/promises';

const reservation=net.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));process.env.PG_PORT=String(reservation.address().port);await new Promise(r=>reservation.close(r));
process.env.PG_DATA_DIR=fixtureDatabaseDir()+randomBytes(6).toString('hex');

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, app, appPort, n = 0;
const STORE_SECRET = 'store-fixture-secret-01';
const STORE_SECRET_B = 'store-fixture-secret-02';

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 10000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appPort = app.address().port;
});
after(async()=>{if(app){app.closeAllConnections();await new Promise(r=>app.close(r));}await pools?.stop();let live=false;try{await access(process.env.PG_DATA_DIR+'/postmaster.pid');live=true;}catch{}if(!live)await rm(process.env.PG_DATA_DIR,{recursive:true,force:true});});

async function ownerUser() {
  const s = await repo.signup({ email: `org${++n}@x.test`, password: 'test-only-password', businessName: 'Org' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  return { s, user };
}
const q = (sc, sql, args = []) => withCtx(pools.appPool, sc.s.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);

async function storeScene(platform = 'wuilt', storeId = 'wst-001') {
  const { s, user } = await ownerUser();
  const ch = await repo.createChannel(user, s.tenantId, { name: 'قناة المتجر' });
  const set = await repo.setStoreConnectionConfig(user, s.tenantId, ch.channel.id, { platform, storeId, webhookSecret: STORE_SECRET });
  assert.deepEqual(set, { ok: true });
  return { s, user, channelId: ch.channel.id };
}

const wuiltBody = (storeId, eventId) => JSON.stringify({
  event: 'PRODUCT_CREATED',
  metadata: { storeId, timestamp: '2026-11-23T06:00:00Z' },
  payload: { id: eventId, title: 'منتج' },
});

async function postStore(channelId, raw, secret, sigOverride) {
  const sig = sigOverride !== undefined ? sigOverride
    : 'sha256=' + createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
  const res = await fetch(`http://127.0.0.1:${appPort}/webhooks/store/${channelId}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-store-signature-256': sig }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const evRows = (channelId) => pools.adminPool.query(
  'select verdict, note, event_type, idempotency_key from store_webhook_events where channel_id=$1 order by id', [channelId])
  .then((r) => r.rows);
const productCount = (tenantId) => pools.adminPool.query('select count(*)::int c from products where tenant_id=$1', [tenantId]).then((r) => r.rows[0].c);
const orderCount = (tenantId) => pools.adminPool.query('select count(*)::int c from orders where tenant_id=$1', [tenantId]).then((r) => r.rows[0].c);

test('الضبط: مالك يحوّل القناة إلى store-webhook؛ غير المالك مرفوض؛ قناة Meta مرفوضة', async () => {
  const { s, user } = await ownerUser();
  const ch = await repo.createChannel(user, s.tenantId, { name: 'قناة' });
  const fakeStaff = { id: 'usr_none', email: 'none@x.test' };
  const denied = await repo.setStoreConnectionConfig(fakeStaff, s.tenantId, ch.channel.id, { platform: 'wuilt', storeId: 'wst-001', webhookSecret: STORE_SECRET });
  assert.equal(denied.error, 404, 'غير العضو لا يرى شيئًا');
  const ok = await repo.setStoreConnectionConfig(user, s.tenantId, ch.channel.id, { platform: 'wuilt', storeId: 'wst-001', webhookSecret: STORE_SECRET });
  assert.deepEqual(ok, { ok: true });
  const kind = (await pools.adminPool.query('select kind from tenant_channels where id=$1', [ch.channel.id])).rows[0].kind;
  assert.equal(kind, 'store-webhook');
  // قناة بإعداد Meta لا تقبل إعداد متجر
  const metaCh = await repo.createChannel(user, s.tenantId, { name: 'ميتا' });
  await repo.setChannelMetaConfig(user, s.tenantId, metaCh.channel.id, { phoneNumberId: '111000111', verifyToken: 'verify-token-fixture-1', appSecret: 'meta-secret-fixture-1' });
  const clash = await repo.setStoreConnectionConfig(user, s.tenantId, metaCh.channel.id, { platform: 'wuilt', storeId: 'wst-001', webhookSecret: STORE_SECRET });
  assert.equal(clash.error, 400);
  assert.match(clash.message, /Meta/);
});

test('حدث wuilt صالح بسرّ صحيح: applied ويُخزَّن متينًا؛ الإعادة الحرفية duplicate بصف واحد', async () => {
  const sc = await storeScene();
  const raw = wuiltBody('wst-001', 'prod-1');
  const first = await postStore(sc.channelId, raw, STORE_SECRET);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.verdict, 'applied');
  assert.equal(first.body.duplicate, false);
  const replay = await postStore(sc.channelId, raw, STORE_SECRET);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.verdict, 'duplicate');
  assert.equal(replay.body.duplicate, true);
  const rows = await evRows(sc.channelId);
  assert.equal(rows.length, 1, 'صف واحد متين رغم الإعادة');
  assert.equal(rows[0].verdict, 'applied');
  assert.equal(rows[0].idempotency_key, 'wuilt:wst-001:PRODUCT_CREATED:prod-1');
  assert.equal(await productCount(sc.s.tenantId), 0, 'لا منتج نشأ');
  assert.equal(await orderCount(sc.s.tenantId), 0, 'لا أوردر نشأ');
});

test('متجر لا يطابق الإعداد: quarantined store-mismatch ويُخزَّن', async () => {
  const sc = await storeScene('wuilt', 'wst-001');
  const w = await postStore(sc.channelId, wuiltBody('wst-other', 'prod-2'), STORE_SECRET);
  assert.equal(w.status, 200);
  assert.equal(w.body.verdict, 'quarantined');
  const rows = await evRows(sc.channelId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].verdict, 'quarantined');
  assert.equal(rows[0].note, 'store-mismatch');
});

test('منصة بلا محوّل: quarantined unsupported-platform', async () => {
  const sc = await storeScene('shoplike9', 'st-9');
  const w = await postStore(sc.channelId, JSON.stringify({ anything: true }), STORE_SECRET);
  assert.equal(w.status, 200);
  assert.equal(w.body.verdict, 'quarantined');
  const rows = await evRows(sc.channelId);
  assert.equal(rows[0].note, 'unsupported-platform');
});

test('مغلّف wuilt غير صالح: quarantined invalid-envelope', async () => {
  const sc = await storeScene();
  const raw = JSON.stringify({ event: 'NOT_A_EVENT', metadata: { storeId: 'wst-001', timestamp: '2026-11-23T06:00:00Z' }, payload: { id: 'x' } });
  const w = await postStore(sc.channelId, raw, STORE_SECRET);
  assert.equal(w.status, 200);
  assert.equal(w.body.verdict, 'quarantined');
  assert.match((await evRows(sc.channelId))[0].note, /^invalid-envelope:/);
});

test('توقيع خاطئ: 401 ولا شيء يُخزَّن؛ قناة موقوفة: 404 ولا شيء يُخزَّن', async () => {
  const sc = await storeScene();
  const raw = wuiltBody('wst-001', 'prod-3');
  const bad = await postStore(sc.channelId, raw, STORE_SECRET_B);
  assert.equal(bad.status, 401);
  assert.equal((await evRows(sc.channelId)).length, 0);
  await repo.revokeChannel(sc.user, sc.s.tenantId, sc.channelId);
  const gone = await postStore(sc.channelId, raw, STORE_SECRET);
  assert.equal(gone.status, 404);
  assert.equal((await evRows(sc.channelId)).length, 0);
});

test('عزل المستأجرين: سرّ مستأجر آخر لا يوقّع، وسجل القناة للمالك صاحبها فقط', async () => {
  const a = await storeScene('wuilt', 'wst-a');
  const b = await storeScene('wuilt', 'wst-b');
  // توقيع بسرّ اتصال B على قناة A: مرفوض (السرّ خاص الاتصال)
  const raw = wuiltBody('wst-a', 'prod-x');
  const cross = await postStore(a.channelId, raw, STORE_SECRET_B);
  assert.equal(cross.status, 401);
  assert.equal((await evRows(a.channelId)).length, 0);
  await postStore(a.channelId, raw, STORE_SECRET);
  // مالك B يقرأ سجل قناة A: لا صفوف (الدالة مقيّدة بمستأجر الجلسة)
  const peek = await repo.listStoreEvents(b.user, b.s.tenantId, a.channelId);
  assert.deepEqual(peek.events, []);
  const own = await repo.listStoreEvents(a.user, a.s.tenantId, a.channelId);
  assert.equal(own.events.length, 1);
  assert.equal(own.events[0].verdict, 'applied');
});

test('دالة الإدراج تعيد تركيب مفتاح عدم التكرار: مفتاح لا يطابق أجزاءه يُرفض', async () => {
  const sc = await storeScene();
  const ctx = { userId: '', tenantId: sc.s.tenantId, tenantSig: null, sessionHash: null, channelId: sc.channelId };
  // سياق قناة حقيقي من القاعدة (نفس مسار الإصدار في التطبيق): الدالة تتطلب
  // session_user = wakeel_auth، فيُصدَر عبر تجمع دور المصادقة نفسه.
  const revision = (await pools.authPool.query('select get_store_connection_config($1) c',[sc.channelId])).rows[0].c.revision;
  const issued = (await pools.authPool.query('select issue_store_channel_context($1,$2) as c', [sc.channelId,revision])).rows[0].c;
  const sep = issued.indexOf(':');
  ctx.tenantId = issued.slice(0, sep); ctx.tenantSig = issued.slice(sep + 1);
  const bad = await withCtx(pools.appPool, ctx, async (c) =>
    (await c.query('select ingest_store_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as r',
      ['wuilt', 'wst-001', 'PRODUCT_CREATED', 'prod-9', null, 'wuilt:wst-001:WRONG:prod-9', 'h'.repeat(64), '{}', 'applied', null])).rows[0].r);
  assert.equal(bad.error, 'مفتاح عدم التكرار لا يطابق أجزاءه');
  assert.equal((await evRows(sc.channelId)).length, 0);
});
