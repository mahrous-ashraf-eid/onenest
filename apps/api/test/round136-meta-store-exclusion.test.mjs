import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 136 (مراجعة 134): الاستبعاد المتبادل Meta/متجر — Meta فوق متجر يُرفض،
// إعدادان متوازيان يتسلسلان على قفل صف القناة فينجح واحد فقط، والحالة المختلطة
// القائمة تُسوّى حتميًا: الإعداد الأقدم يبقى والأحدث يُحذف ويُضبط kind للفائز.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5538';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;
const STORE_SECRET = 'store-fixture-secret-01';
const META = { phoneNumberId: '111000111', verifyToken: 'verify-token-fixture-1', appSecret: 'meta-secret-fixture-1' };

before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => { await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `org${++n}@x.test`, password: 'test-only-password', businessName: 'Org' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const ch = await repo.createChannel(user, s.tenantId, { name: 'قناة' });
  return { s, user, channelId: ch.channel.id };
}
const configCounts = (channelId) => pools.adminPool.query(
  `select (select count(*)::int from channel_meta_config where channel_id=$1) meta,
          (select count(*)::int from store_connection_config where channel_id=$1) store,
          (select kind from tenant_channels where id=$1) kind`, [channelId]).then((r) => r.rows[0]);

test('Meta فوق متجر مرفوض: الاستبعاد متبادل', async () => {
  const sc = await scene();
  const st = await repo.setStoreConnectionConfig(sc.user, sc.s.tenantId, sc.channelId, { platform: 'wuilt', storeId: 'wst-001', webhookSecret: STORE_SECRET });
  assert.deepEqual(st, { ok: true });
  const mt = await repo.setChannelMetaConfig(sc.user, sc.s.tenantId, sc.channelId, META);
  assert.equal(mt.error, 400);
  assert.match(mt.message, /متجر/);
  const c = await configCounts(sc.channelId);
  assert.deepEqual([c.meta, c.store, c.kind], [0, 1, 'store-webhook']);
});

test('إعدادان متوازيان على قناة واحدة: ينجح واحد فقط والحالة النهائية إعداد واحد', async () => {
  const sc = await scene();
  const [a, b] = await Promise.all([
    repo.setStoreConnectionConfig(sc.user, sc.s.tenantId, sc.channelId, { platform: 'wuilt', storeId: 'wst-001', webhookSecret: STORE_SECRET }),
    repo.setChannelMetaConfig(sc.user, sc.s.tenantId, sc.channelId, META),
  ]);
  const oks = [a, b].filter((x) => x.ok).length;
  const errs = [a, b].filter((x) => x.error === 400).length;
  assert.equal(oks, 1, `أحدهما فقط ينجح: ${JSON.stringify([a, b])}`);
  assert.equal(errs, 1, 'الخاسر يرى إعداد الفائز بعد القفل');
  const c = await configCounts(sc.channelId);
  assert.equal(c.meta + c.store, 1, 'لا حالة مختلطة مهما كان ترتيب السباق');
});

test('حالة مختلطة قائمة تُحجَر بلا حذف ولا اختيار: السجلان محفوظان والدخول مغلق', async () => {
  const sc = await scene();
  // حالة مختلطة مزروعة مباشرة (ما كان يمكن أن تنشأ قبل 100)
  await pools.adminPool.query(
    `insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret)
     values ($1, '111000111', 'verify-token-fixture-1', 'meta-secret-fixture-1')`, [sc.channelId]);
  await pools.adminPool.query(
    `insert into store_connection_config (channel_id, platform, store_id, webhook_secret)
     values ($1, 'wuilt', 'wst-001', $2)`, [sc.channelId, STORE_SECRET]);
  const fixed = (await pools.adminPool.query('select reconcile_mixed_channel_configs() as f')).rows[0].f;
  assert.equal(fixed, 1);
  const c = await configCounts(sc.channelId);
  assert.deepEqual([c.meta, c.store], [1, 1], 'لا حذف ولا اختيار آلي');
  const st = (await pools.adminPool.query('select status from tenant_channels where id=$1', [sc.channelId])).rows[0].status;
  assert.equal(st, 'conflicted');
  // فشل مغلق على مساري الدخول الموقَّعين: أي حديث 404 ولا شيء يُخزَّن
  const raw = JSON.stringify({ event: 'PRODUCT_CREATED', metadata: { storeId: 'wst-001', timestamp: '2026-11-23T06:00:00Z' }, payload: { id: 'p1' } });
  const { createHmac } = await import('node:crypto');
  const sig = 'sha256=' + createHmac('sha256', STORE_SECRET).update(raw, 'utf8').digest('hex');
  const w = await repo.storeWebhookInbound(sc.channelId, raw, sig);
  assert.equal(w.error, 404);
  const m = await repo.metaWebhookInbound(sc.channelId, '{}', 'sha256=x');
  assert.equal(m.error, 404);
  const n = await pools.adminPool.query('select count(*)::int c from store_webhook_events where channel_id=$1', [sc.channelId]);
  assert.equal(n.rows[0].c, 0, 'لا تخزين أثناء الحجر');
});

test('الحل قرار مالك صريح: الاختيار يحذف الطرف الآخر بقرار موثق وينشّط القناة', async () => {
  const sc = await scene();
  await pools.adminPool.query(
    `insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret)
     values ($1, '111000111', 'verify-token-fixture-1', 'meta-secret-fixture-1')`, [sc.channelId]);
  await pools.adminPool.query(
    `insert into store_connection_config (channel_id, platform, store_id, webhook_secret)
     values ($1, 'wuilt', 'wst-001', $2)`, [sc.channelId, STORE_SECRET]);
  await pools.adminPool.query('select reconcile_mixed_channel_configs()');
  // غير المالك مرفوض
  const denied = await repo.resolveChannelConfigConflict({ id: 'usr_none' }, sc.s.tenantId, sc.channelId, { keep: 'meta' });
  assert.equal(denied.error, 404);
  // اختيار غير معروف مرفوض
  const bad = await repo.resolveChannelConfigConflict(sc.user, sc.s.tenantId, sc.channelId, { keep: 'both' });
  assert.equal(bad.error, 400);
  // الاحتفاظ بالمتجر: Meta يُحذف بقرار المالك، القناة نشطة store-webhook
  const ok = await repo.resolveChannelConfigConflict(sc.user, sc.s.tenantId, sc.channelId, { keep: 'store' });
  assert.deepEqual(ok, { ok: true, kept: 'store' });
  const c = await configCounts(sc.channelId);
  assert.deepEqual([c.meta, c.store, c.kind], [0, 1, 'store-webhook']);
  const st = (await pools.adminPool.query('select status from tenant_channels where id=$1', [sc.channelId])).rows[0].status;
  assert.equal(st, 'active');
  // بعد الحل: الدخول يعمل، ولا حل ثانٍ على قناة غير مختلطة
  const raw = JSON.stringify({ event: 'PRODUCT_CREATED', metadata: { storeId: 'wst-001', timestamp: '2026-11-23T06:00:00Z' }, payload: { id: 'p2' } });
  const { createHmac } = await import('node:crypto');
  const sig = 'sha256=' + createHmac('sha256', STORE_SECRET).update(raw, 'utf8').digest('hex');
  const w = await repo.storeWebhookInbound(sc.channelId, raw, sig);
  assert.equal(w.verdict, 'applied');
  const again = await repo.resolveChannelConfigConflict(sc.user, sc.s.tenantId, sc.channelId, { keep: 'meta' });
  assert.equal(again.error, 400);
});

test('دور التطبيق لا يملك التسوية العابرة للمستأجرين: 42501 ولا مساس بأي قناة (مراجعة 138/ترحيل 102)', async () => {
  const sc = await scene();
  await pools.adminPool.query(
    `insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret)
     values ($1, '111000111', 'verify-token-fixture-1', 'meta-secret-fixture-1')`, [sc.channelId]);
  await pools.adminPool.query(
    `insert into store_connection_config (channel_id, platform, store_id, webhook_secret)
     values ($1, 'wuilt', 'wst-001', $2)`, [sc.channelId, STORE_SECRET]);
  await assert.rejects(
    pools.appPool.query('select reconcile_mixed_channel_configs()'),
    (e) => String(e.message).includes('42501') || /permission denied/i.test(String(e.message)));
  const st = (await pools.adminPool.query('select status from tenant_channels where id=$1', [sc.channelId])).rows[0].status;
  assert.equal(st, 'active', 'محاولة الدور المرفوضة لم تمس القناة');
  // هوية الترحيل (المالك) تسوّي: الحجر يعمل من حيث الترحيل فقط
  const fixed = (await pools.adminPool.query('select reconcile_mixed_channel_configs() as f')).rows[0].f;
  assert.equal(fixed, 1);
});
