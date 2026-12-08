import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 146 (مراجعة 144): استمرارات أفعال المساعد بعد await لا تكتب في
// المحادثة الخاطئة — جيل محادثة رتيب (convGen) يبطل النجاح والخطأ معًا، ودورات
// أ←ب←أ (المساواة بالمعرّف تفوتها). سيناريو المراجعة الحرفي: رد sales-assist
// المتأخر من أ لا يعيد ملء inMsg بعد التبديل إلى ب.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5553';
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

test('ردود المساعد المتأخرة (نجاح/خطأ/أ←ب←أ) لا تكتب في المحادثة الحالية', async () => {
  const s = await repo.signup({ email: 'conv-gen@x.test', password: 'test-only-password', businessName: 'متجر الأجيال' });
  const u = await repo.userByToken(s.token);
  u._sessionHash = tokenHash(s.token); u.sigTenant = s.tenantId;
  u.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.addProduct(u, s.tenantId, { title: 'شنطة جلد', price: 100, stock: 5 });
  await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل أول', body: 'عايز شنطة جلد', eventId: 'cg-ev-1' });
  await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل ثانٍ', body: 'السعر كام', eventId: 'cg-ev-2' });

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));

  // اعتراض: أول sales-assist متأخر 1.5s (نجاح)، أول infer يُجهض بعد 1s (خطأ)،
  // أول suggest متأخر 1.5s (نجاح في دورة أ←ب←أ)
  let salesSeen = 0, inferSeen = 0, suggestSeen = 0;
  await p.setRequestInterception(true);
  p.on('request', (req) => {
    const u2 = req.url();
    if (u2.includes('/sales-assist') && salesSeen++ === 0)
      setTimeout(() => req.continue().catch(() => {}), 1500);
    else if (u2.includes('/infer') && !u2.includes('/inference-runs') && inferSeen++ === 0)
      setTimeout(() => req.abort().catch(() => {}), 1000);
    else if (u2.includes('/suggest') && suggestSeen++ === 0)
      setTimeout(() => req.continue().catch(() => {}), 1500);
    else req.continue().catch(() => {});
  });

  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2, t3) => {
    sessionStorage.setItem('wk_token', t1);
    sessionStorage.setItem('wk_tenant', t2);
    sessionStorage.setItem('wk_email', t3);
  }, s.token, s.tenantId, 'conv-gen@x.test');
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(1200);
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await wait(1000);

  const openConvByName = (name, settle = 1200) => p.evaluate((n) => {
    const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
    rows.find((r) => r.textContent.includes(n))?.click();
  }, name).then(() => wait(settle));
  const inMsg = () => p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  const quoteHtml = () => p.evaluate(() => document.querySelector('#quoteList')?.innerHTML ?? '');

  // 1) نجاح متأخر: sales-assist لأ يتأخر؛ التبديل لب قبل الاستقرار؛ لا كتابة
  await openConvByName('عميل أول');
  await p.evaluate(() => document.querySelector('[data-action="salesAssist"]')?.click());
  await wait(300);
  assert.equal(salesSeen, 1, 'طلب sales-assist لأ انطلق');
  await openConvByName('عميل ثانٍ');
  await wait(1800); // استقر رد أ المتأخر بعد التبديل
  assert.equal((await inMsg()).trim(), '', 'رد sales-assist المتأخر كتب في محادثة ب!');
  assert.ok(!(await quoteHtml()).includes('شنطة'), 'قوائم أ أُعيد تحميلها في ب');

  // 2) خطأ متأخر: infer لأ يُجهض؛ التبديل لب؛ لا رسالة خطأ زائفة
  await openConvByName('عميل أول');
  await p.evaluate(() => document.querySelector('[data-action="runInference"]')?.click());
  await wait(300);
  assert.equal(inferSeen, 1, 'طلب infer لأ انطلق');
  await openConvByName('عميل ثانٍ');
  await wait(1600);
  assert.equal((await inMsg()).trim(), '', 'خطأ infer المتأخر كتب في محادثة ب!');

  // 3) دورة أ←ب←أ: suggest لأ متأخر؛ أ→ب→أ قبل الاستقرار؛ المساواة كانت ستفوتها
  await openConvByName('عميل أول');
  await p.evaluate(() => document.querySelector('[data-action="suggestReply"]')?.click());
  await wait(300);
  assert.equal(suggestSeen, 1, 'طلب suggest لأ انطلق');
  await openConvByName('عميل ثانٍ', 300);
  await openConvByName('عميل أول');
  await wait(1600); // استقر رد suggest المتأخر ونحن مجددًا على أ
  assert.equal((await inMsg()).trim(), '', 'رد suggest المتأخر كتب بعد دورة أ←ب←أ!');

  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة: ' + pageErrors.join(' | '));
  await p.close();
});
