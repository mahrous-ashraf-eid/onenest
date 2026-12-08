// حرس بيانات العرض: عدّ حسابات .local والمتاجر بتاعتها، رسالة الرفض، ومسار الجهوزية لمالك المنصة.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT = '5599'; process.env.PG_DATA_DIR = '/tmp/on-demo-pg'; process.env.AI_PROVIDER = 'mock';
const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { demoData, demoRefusalMessage, realRunRefusal, DEMO_EMAIL_DOMAIN } = await import('../src/demo-data.mjs');

test('demo data guard', async (t) => {
  const pools = await bootDb({ fresh: true, owner: true });
  try {
    const empty = await demoData(pools);
    assert.deepEqual(empty, { users: 0, tenants: 0, total: 0 });
    assert.equal(await realRunRefusal(pools), null, 'clean database boots');

    await pools.adminPool.query("insert into users (id,email,name,password_hash) values ('usr_demo1',$1,'مالك تجريبي','x')", ['owner' + DEMO_EMAIL_DOMAIN]);
    await pools.adminPool.query("insert into tenants (id,business_name) values ('ten_demo1','متجر تجريبي')");
    await pools.adminPool.query("insert into memberships (tenant_id,user_id,role) values ('ten_demo1','usr_demo1','owner')");
    await pools.adminPool.query("insert into users (id,email,name,password_hash) values ('usr_real1','real@shop.com','مالك حقيقي','x')");
    await pools.adminPool.query("insert into tenants (id,business_name) values ('ten_real1','متجر حقيقي')");
    await pools.adminPool.query("insert into memberships (tenant_id,user_id,role) values ('ten_real1','usr_real1','owner')");

    const d = await demoData(pools);
    assert.equal(d.users, 1, 'demo users counted');
    assert.equal(d.tenants, 1, 'demo tenants counted');
    assert.equal(d.total, 2);

    const refusal = await realRunRefusal(pools);
    assert.ok(Array.isArray(refusal), 'real run refuses a demo database');
    const msg = demoRefusalMessage(d).join(' ');
    assert.match(msg, /مرفوض التشغيل في الوضع الحقيقي/);
    assert.match(msg, /1 حساب/);

    const repo = new Repo(pools);
    assert.equal((await repo.platformReadiness({ id: 'usr_real1', is_platform_admin: false })).error, 403);
    const ready = await repo.platformReadiness({ id: 'usr_real1', is_platform_admin: true });
    assert.equal(ready.demoData.present, true);
    assert.equal(ready.demoData.users, 1);
    assert.equal(ready.demoData.tenants, 1);
  } finally {
    await pools.stop();
  }
});
