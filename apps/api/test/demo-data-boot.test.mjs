// مسار الرفض عند الإقلاع فعليًا: نفس قاعدة Postgres المحلية، بس العملية بتقلع بـNODE_ENV=production
// وبـDATABASE_URL وكلمات سر أدوار حقيقية (مش كلمات التطوير)، والقاعدة فيها حساب عرض على دومين .local.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
const PORT = '5601', DIR = '/tmp/on-e2e-pg';
const APP_PW = 'E2eAppRoleSecret-0123456789abcdefghijklmn', AUTH_PW = 'E2eAuthRoleSecret-0123456789abcdefghijklmn', PLAT_PW = 'E2ePlatRoleSecret-0123456789abcdefghijklmn';
Object.assign(process.env, { PG_PORT: PORT, PG_DATA_DIR: DIR, AI_PROVIDER: 'mock', APP_DB_PASSWORD: APP_PW, APP_AUTH_PASSWORD: AUTH_PW, APP_PLATFORM_PASSWORD: PLAT_PW });
const { bootDb } = await import('../src/db.mjs');

const start = (extraEnv) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['src/index.mjs'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: `postgres://wakeel:wakeel@127.0.0.1:${PORT}/wakeel`,
      APP_DB_PASSWORD: APP_PW, APP_AUTH_PASSWORD: AUTH_PW, APP_PLATFORM_PASSWORD: PLAT_PW, PORT: '5611', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => out += d); child.stderr.on('data', (d) => out += d);
  const timer = setTimeout(() => child.kill(), 12000);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
});

test('real run refuses to boot on a database with demo data, and boots when it is clean', async () => {
  const pools = await bootDb({ fresh: true, owner: true });
  try {
    await pools.adminPool.query("insert into users (id,email,name,password_hash) values ('usr_demo_e2e',$1,'مالك تجريبي','x')", ['owner@onenest.local']);
    await pools.adminPool.query("insert into tenants (id,business_name) values ('ten_demo_e2e','متجر تجريبي')");
    await pools.adminPool.query("insert into memberships (tenant_id,user_id,role) values ('ten_demo_e2e','usr_demo_e2e','owner')");

    const refused = await start({});
    assert.equal(refused.code, 1, 'process exits non-zero: ' + refused.out.slice(0, 300));
    assert.match(refused.out, /مرفوض التشغيل في الوضع الحقيقي/);
    assert.match(refused.out, /بيانات عرض/);

    await pools.adminPool.query("delete from memberships where user_id = 'usr_demo_e2e'");
    await pools.adminPool.query("delete from tenants where id = 'ten_demo_e2e'");
    await pools.adminPool.query("delete from users where id = 'usr_demo_e2e'");

    const started = await start({});
    assert.notEqual(started.code, 1, 'clean database boots: ' + started.out.slice(0, 300));
    assert.match(started.out, /wakeel api \+ web on/);
  } finally {
    await pools.stop();
  }
});
