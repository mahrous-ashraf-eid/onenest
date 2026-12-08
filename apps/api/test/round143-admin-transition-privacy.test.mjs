import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 143 (مراجعة 142 follow-through): نقل آلية جيل الهوية إلى وحدة المشغّل
// admin.js — رد قوائم المنصة المتأخر بعد الخروج لا يعيد ملء DOM، سواء كانت
// الوجهة التالية شاشة دخول (بلا جلسة)، مشغّلًا آخر، أو حسابًا بدور خاطئ
// (تاجر عادي). الرد المتأخر يحمل محتوى مُعلَّم مزيّفًا عبر الاعتراض حتى يكون
// أي تسرّب ظاهرًا حتميًا في الافتراضات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5549';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, app, port, browser;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  app = createApp(repo, { rateLimitMax: 100000 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  port = app.address().port;
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); await new Promise((r) => app.close(r)); await pools.stop(); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const MARKER_A = 'مؤسسة-متأخرة-مزيفة-أ';
const MARKER_B = 'قائمة-متأخرة-مزيفة-ب';
const fakeTenants = (name) => JSON.stringify({
  tenants: [{ id: 't-fake', businessName: name, balance: 1, memberCount: 1, pendingTopups: 0, openBookingHolds: 0, heldReceiptEvidence: 0, createdAt: new Date().toISOString() }],
});

test('رد قوائم المنصة المتأخر لا يكتب بعد الخروج: بلا جلسة، مشغّل آخر، دور خاطئ', async () => {
  const a = await repo.signup({ email: 'op-a@x.test', password: 'test-only-password', businessName: 'متجر أ الحقيقي' });
  const b = await repo.signup({ email: 'op-b@x.test', password: 'test-only-password', businessName: 'متجر ب الحقيقي' });
  await repo.signup({ email: 'merch@x.test', password: 'test-only-password', businessName: 'متجر التاجر' });
  await pools.adminPool.query('update users set is_platform_admin = true where email = $1', ['op-a@x.test']);
  await pools.adminPool.query('update users set is_platform_admin = true where email = $1', ['op-b@x.test']);

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));

  // اعتراض /api/platform/tenants: الأولى (لأ) متأخرة + مُعلَّمة، الثانية (لب)
  // حقيقية، الثالثة (تحديث يدوي قبل خروج ب) متأخرة + مُعلَّمة.
  let tenantsSeen = 0;
  await p.setRequestInterception(true);
  p.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/platform/tenants') && !u.includes('/api/platform/tenants/')) {
      const n = ++tenantsSeen;
      if (n === 1) setTimeout(() => req.respond({ status: 200, contentType: 'application/json', body: fakeTenants(MARKER_A) }).catch(() => {}), 1500);
      else if (n === 3) setTimeout(() => req.respond({ status: 200, contentType: 'application/json', body: fakeTenants(MARKER_B) }).catch(() => {}), 1500);
      else req.continue().catch(() => {});
    } else req.continue().catch(() => {});
  });

  const tenantsHtml = () => p.evaluate(() => document.querySelector('#tenantsList')?.innerHTML ?? '');
  const login = async (email, pass) => {
    await p.evaluate((e1, p1) => {
      document.querySelector('#email').value = e1;
      document.querySelector('#pass').value = p1;
      document.querySelector('[data-action="doLogin"]')?.click();
    }, email, pass);
  };

  await p.goto(`http://127.0.0.1:${port}/admin.html`, { waitUntil: 'networkidle0' });

  // 1) أ يدخل؛ طلب القوائم معلّق؛ خروج قبل وصوله — الوجهة: شاشة دخول بلا جلسة
  await login('op-a@x.test', 'test-only-password');
  await wait(700); // دخول أ تم وطلب القوائم الأول معلّق (1.5s)
  assert.equal(tenantsSeen, 1, 'طلب قوائم أ انطلق');
  await p.evaluate(() => document.querySelector('[data-action="logout"]')?.click());
  await wait(300);
  assert.equal(await tenantsHtml(), '', 'الخروج مسح القائمة فورًا');
  await wait(1600); // وصل رد أ المُعلَّم بعد الخروج
  assert.ok(!(await tenantsHtml()).includes(MARKER_A), 'رد أ المتأخر كتب في شاشة الدخول!');
  assert.equal(await tenantsHtml(), '', 'القائمة بقيت فارغة بلا جلسة');

  // 2) دخول المشغّل ب من النموذج نفسه؛ رده الحقيقي يستقر؛ لا أثر لمُعلِّم أ
  await login('op-b@x.test', 'test-only-password');
  await wait(1800);
  const htmlB = await tenantsHtml();
  assert.ok(htmlB.includes('متجر أ الحقيقي'), 'قائمة ب تعرض البيانات الحقيقية');
  assert.ok(!htmlB.includes(MARKER_A), 'مُعلِّم أ تسرّب إلى جلسة ب');

  // 3) ب يحدّث القوائم (طلب معلّق) ثم يخرج؛ دخول تاجر عادي (دور خاطئ)
  await p.evaluate(() => window.loadTenants && window.loadTenants());
  await wait(400);
  assert.equal(tenantsSeen, 3, 'طلب التحديث الثالث انطلق');
  await p.evaluate(() => document.querySelector('[data-action="logout"]')?.click());
  await wait(300);
  assert.equal(await tenantsHtml(), '', 'خروج ب مسح القائمة فورًا');
  await login('merch@x.test', 'test-only-password');
  await wait(1200);
  const loginMsg = await p.evaluate(() => document.querySelector('#loginMsg')?.textContent ?? '');
  assert.ok(loginMsg.includes('ليس حساب مشغّل'), 'رسالة رفض الدور ظاهرة: ' + loginMsg);
  const consoleHidden = await p.evaluate(() => document.querySelector('#consoleView')?.classList.contains('hidden'));
  assert.equal(consoleHidden, true, 'وحدة التحكم مخفية للدور الخاطئ');
  await wait(1600); // وصل رد ب المُعلَّم بعد رفض الدور
  const htmlM = await tenantsHtml();
  assert.ok(!htmlM.includes(MARKER_B), 'رد ب المتأخر كتب في جلسة الدور الخاطئ!');
  assert.equal(htmlM, '', 'القائمة بقيت فارغة للدور الخاطئ');

  assert.deepEqual(pageErrors.filter((e) => !e.includes('stale-auth-generation')), [],
    'لا أخطاء صفحة ظاهرة: ' + pageErrors.join(' | '));
  await p.close();
});
