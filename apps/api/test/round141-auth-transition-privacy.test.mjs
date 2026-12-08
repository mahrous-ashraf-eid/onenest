import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 141 (مراجعة 140/141): خصوصية انتقال الهوية على نفس الجهاز — بآلية
// مركزية (جيل authGen الرتيب + رمي StaleResponseError داخل api). سيناريو المراجعة
// الحرفي: رد محادثات أ المتأخر يصل بعد ما استقر رد ب الفارغ — يجب ألا يكتب فوق
// واجهة ب أبدًا، نجاحًا كان الرد المتأخر أم فشلًا، وبلا إعادة محاولة للكتابات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5548';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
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

test('الخروج يمسح، ورد أ المتأخر (نجاح أو فشل) لا يكتب فوق واجهة ب المستقرة', async () => {
  const a = await repo.signup({ email: 'priv-a@x.test', password: 'test-only-password', businessName: 'متجر أ' });
  const ua = await repo.userByToken(a.token);
  ua._sessionHash = tokenHash(a.token); ua.sigTenant = a.tenantId;
  ua.tenantSig = await repo.issueTenantContext(a.token, a.tenantId);
  await repo.generateCaption(ua, a.tenantId, { productTitle: 'منتج أ', price: 100, idempotencyKey: 'priv-cap-a' });
  await repo.simulateInbound(ua, a.tenantId, { customerName: 'عميل خاص بأ', body: 'السلام عليكم', eventId: 'priv-ev-a1' });
  const b = await repo.signup({ email: 'priv-b@x.test', password: 'test-only-password', businessName: 'متجر ب' });

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  const loginViaReload = async (tk, tn, email) => {
    await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
    await p.evaluate((t1, t2, t3) => {
      sessionStorage.setItem('wk_token', t1);
      sessionStorage.setItem('wk_tenant', t2);
      sessionStorage.setItem('wk_email', t3);
    }, tk, tn, email);
    await p.reload({ waitUntil: 'networkidle0' });
    await wait(1200);
  };
  const stmtHtml = () => p.evaluate(() => document.querySelector('#usageStatement')?.innerHTML ?? '');
  const balText = () => p.evaluate(() => document.querySelector('#balance')?.textContent ?? '');
  const convHtml = () => p.evaluate(() => document.querySelector('#convList')?.innerHTML ?? '');

  // 1) أ يرى كشفه، والخروج يمسح DOM فورًا
  await loginViaReload(a.token, a.tenantId, 'priv-a@x.test');
  await p.evaluate(() => document.querySelector('[data-view="account"]')?.click());
  await wait(1500);
  assert.ok((await stmtHtml()).includes('caption'), 'كشف أ معروض قبل الخروج');
  await p.evaluate(() => document.querySelector('[data-action="logout"]')?.click());
  await wait(300);
  assert.equal(await stmtHtml(), '', 'الكشف ممسوح فور الخروج');
  assert.equal(await balText(), '', 'الرصيد ممسوح فور الخروج');
  assert.equal(await convHtml(), '', 'المحادثات ممسوحة فور الخروج');

  // 2) سيناريو المراجعة: محادثات أ متأخرة 1.5s؛ خروج؛ دخول ب من نموذج الدخول
  //    بلا تنقّل؛ رد ب الفارغ يستقر أولًا؛ ثم يُطلق رد أ — يجب ألا يكتب شيئًا.
  //    ورصيد أ يُجهض (فشل متأخر) — يجب ألا يعيد ملء الرصيد ولا يرمي خطأ ظاهرًا.
  let convSeen = 0, balSeen = 0;
  await p.setRequestInterception(true);
  p.on('request', (req) => {
    const u = req.url();
    if (u.includes('/inbox/conversations') && !u.includes('/messages') && convSeen++ === 0)
      setTimeout(() => req.continue().catch(() => {}), 1500);
    else if (u.includes('/credits/balance') && balSeen++ === 0)
      setTimeout(() => req.abort().catch(() => {}), 1000);
    else req.continue().catch(() => {});
  });
  await loginViaReload(a.token, a.tenantId, 'priv-a@x.test');
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await wait(300); // طلب محادثات أ معلق (متأخر)
  await p.evaluate(() => document.querySelector('[data-action="logout"]')?.click());
  await wait(300);
  // دخول ب من نموذج الدخول نفسه — بلا إعادة تحميل (نفس سياق JS، جيلان زادا)
  await p.evaluate((email, pass) => {
    document.querySelector('#liEmail').value = email;
    document.querySelector('#liPass').value = pass;
    document.querySelector('[data-action="doLogin"]')?.click();
  }, 'priv-b@x.test', 'test-only-password');
  await wait(1500); // دخول ب وجلبه الفارغ يستقران قبل إطلاق رد أ
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await wait(1200); // ب يعرض حالته (فارغة) قبل وصول رد أ المتأخر
  await wait(1500); // أُطلق رد أ المتأخر (1500ms) وأجهض رصيده (1000ms)
  const convAfter = await convHtml();
  assert.ok(!convAfter.includes('عميل خاص بأ'), 'رد أ المتأخر كتب فوق واجهة ب!');
  // رصيد ب (20 تجريبي) يظهر لب؛ رصيد أ (19.8 بعد خصم الكابشن) لا يظهر أبدًا
  const bal = await balText();
  assert.notEqual(bal, '19.8', 'رد رصيد أ المجهض/المتأخر كتب رصيد أ في جلسة ب');
  assert.equal(bal, '20', 'رصيد ب نفسه هو المعروض');
  assert.deepEqual(pageErrors.filter((e) => !e.includes('stale-auth-generation')), [],
    'لا أخطاء صفحة ظاهرة من الرميات المبتلعة: ' + pageErrors.join(' | '));
  await p.setRequestInterception(false);

  // 3) المستخدم التالي على نفس الجهاز لا يرى شيئًا من أ في كشفه
  await loginViaReload(b.token, b.tenantId, 'priv-b@x.test');
  await p.evaluate(() => document.querySelector('[data-view="account"]')?.click());
  await wait(1800);
  const htmlB = await stmtHtml();
  assert.ok(!htmlB.includes('caption'), 'كشف ب خالٍ من خصومات أ');
  await p.close();
});
