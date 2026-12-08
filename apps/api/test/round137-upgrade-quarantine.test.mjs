import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 137 (مراجعة 136): مسار الترقية الحقيقي — حالة مختلطة قائمة قبل 100
// تمر عبر 100+101 كما في الترقية الفعلية فيحفظ الترحيل السجلّين معًا ويحجر
// القناة (conflicted) بلا حذف ولا اختيار. وإيقاف قناة محجوزة حق دائم للمالك
// بلا إجبار على حسم الفائز. يبني الاختبار نسخة مصدر حتى 099 (بلا 100/101)،
// يزرع الحالة المختلطة، ثم يقلع بالمصدر الحقيقي fresh:false (نمط اختبار 058).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, rm, symlink, mkdir } from 'node:fs/promises';

const PG_DIR = fixtureDatabaseDir();
const STAGE = fixtureDatabaseDir();
process.env.PG_PORT = '5539';
process.env.PG_DATA_DIR = PG_DIR;

let pools;
after(async () => { if (pools) await pools.stop(); });

test('ترقية حالة مختلطة من 099 عبر 100+101: السجلان محفوظان والقناة conflicted والإيقاف للمالك', async () => {
  await rm(STAGE, { recursive: true, force: true });
  await mkdir(STAGE, { recursive: true });
  await cp(new URL('../src', import.meta.url).pathname, STAGE + '/src', { recursive: true });
  await cp(new URL('../migrations', import.meta.url).pathname, STAGE + '/migrations', { recursive: true });
  await cp(new URL('../package.json', import.meta.url).pathname, STAGE + '/package.json');
  await rm(STAGE + '/migrations/100_store_meta_mutual_exclusion.sql', { force: true });
  await rm(STAGE + '/migrations/101_mixed_config_quarantine.sql', { force: true });
  await rm(STAGE + '/migrations/102_reconcile_role_lockdown.sql', { force: true });
  await symlink(new URL('../../../node_modules', import.meta.url).pathname, STAGE + '/node_modules', 'dir');

  // مرحلة 099: حالة مختلطة قائمة قبل وصول الترحيلين
  let channelId;
  {
    const { bootDb } = await import(STAGE + '/src/db.mjs');
    const { Repo, tokenHash } = await import(STAGE + '/src/repo.mjs');
    const p0 = await bootDb({ fresh: true, owner: true });
    const r0 = new Repo(p0);
    const s = await r0.signup({ email: 'upgrade137@x.test', password: 'test-only-password', businessName: 'ترقية' });
    const user = await r0.userByToken(s.token);
    user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
    user.tenantSig = await r0.issueTenantContext(s.token, s.tenantId);
    const ch = await r0.createChannel(user, s.tenantId, { name: 'قناة' });
    channelId = ch.channel.id;
    await p0.adminPool.query(
      `insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret)
       values ($1, '111000111', 'verify-token-fixture-1', 'meta-secret-fixture-1')`, [channelId]);
    await p0.adminPool.query(
      `insert into store_connection_config (channel_id, platform, store_id, webhook_secret)
       values ($1, 'wuilt', 'wst-001', 'store-fixture-secret-01')`, [channelId]);
    await p0.stop();
  }

  // الترقية الفعلية: المصدر الحقيقي fresh:false على نفس الدليل — تُطبَّق 100+101
  {
    const { bootDb } = await import('../src/db.mjs');
    const { Repo, tokenHash } = await import('../src/repo.mjs');
    pools = await bootDb({ fresh: false, owner: true });
    const repo = new Repo(pools);
    const c = (await pools.adminPool.query(
      `select (select count(*)::int from channel_meta_config where channel_id=$1) meta,
              (select count(*)::int from store_connection_config where channel_id=$1) store,
              status from tenant_channels where id=$1`, [channelId])).rows[0];
    assert.deepEqual([c.meta, c.store], [1, 1], 'الترحيل حفظ السجلّين — لا حذف');
    assert.equal(c.status, 'conflicted', 'القناة محجوزة بلا اختيار');

    // دخول مسارَي الويبهوك مغلق أثناء الحجر
    const w = await repo.storeWebhookInbound(channelId, '{}', 'sha256=x');
    assert.equal(w.error, 404);

    // إيقاف المالك متاح بلا حسم فائز
    const user = { id: null };
    const ownerRow = (await pools.adminPool.query(
      'select user_id, tenant_id from memberships where tenant_id = (select tenant_id from tenant_channels where id=$1) and role=$2', [channelId, 'owner'])).rows[0];
    const login = await repo.login({ email: 'upgrade137@x.test', password: 'test-only-password' });
    assert.ok(login.token, JSON.stringify(login));
    const owner = await repo.userByToken(login.token);
    owner._sessionHash = tokenHash(login.token); owner.sigTenant = ownerRow.tenant_id;
    owner.tenantSig = await repo.issueTenantContext(login.token, ownerRow.tenant_id);
    const rv = await repo.revokeChannel(owner, ownerRow.tenant_id, channelId);
    assert.deepEqual(rv, { ok: true }, JSON.stringify(rv));
    const st = (await pools.adminPool.query('select status from tenant_channels where id=$1', [channelId])).rows[0].status;
    assert.equal(st, 'revoked');
    // بعد الإيقاف: لا حسم صراع ولا دخول
    const rs = await repo.resolveChannelConfigConflict(owner, ownerRow.tenant_id, channelId, { keep: 'meta' });
    assert.equal(rs.error, 400);
    void user;
  }
});
