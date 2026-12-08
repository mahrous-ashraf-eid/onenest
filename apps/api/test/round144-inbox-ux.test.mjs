import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 144 (مراجعة 142): مسألتان صغيرتان من التقاطات الرحلات —
// 1) التبديل بين المحادثات كان يُبقي حالة المساعد العابرة (inMsg) من المحادثة
//    السابقة؛ الآن يُمسح عند فتح محادثة مختلفة فقط (إعادة فتح نفسها بعد اقتراح
//    رد لا تمسح رسالتها الموضوعة للتو).
// 2) محافظة فارغة في نموذج الأوردر كانت تصل للخادم فترد «غير مدعومة»؛ الآن
//    موجّه اختيار عميلًا (بلا طلب شبكة) + رسالة اختيار من الخادم للفارغة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5550';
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

test('حالة المساعد لا تعبر المحادثات، والمحافظة الفارغة موجّه اختيار', async () => {
  const s = await repo.signup({ email: 'ux@x.test', password: 'test-only-password', businessName: 'متجر التجربة' });
  const u = await repo.userByToken(s.token);
  u._sessionHash = tokenHash(s.token); u.sigTenant = s.tenantId;
  u.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.addProduct(u, s.tenantId, { title: 'منتج تجريبي', price: 100, stock: 5 });
  await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل أول', body: 'عايز أطلب', eventId: 'ux-ev-1' });
  await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل ثانٍ', body: 'السعر كام', eventId: 'ux-ev-2' });

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2, t3) => {
    sessionStorage.setItem('wk_token', t1);
    sessionStorage.setItem('wk_tenant', t2);
    sessionStorage.setItem('wk_email', t3);
  }, s.token, s.tenantId, 'ux@x.test');
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(1200);

  // 1) افتح المحادثة الأولى واطلب اقتراح رد — الرسالة العابرة تظهر
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await wait(1000);
  await p.evaluate(() => document.querySelectorAll('#convList [data-action="openConversation"]')[0]?.click());
  await wait(1200);
  await p.evaluate(() => document.querySelector('[data-action="suggestReply"]')?.click());
  await wait(1500);
  const inMsgShown = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.ok(inMsgShown.trim().length > 0, 'رسالة اقتراح الرد العابرة ظاهرة: ' + inMsgShown);

  // التبديل للمحادثة الثانية يمسحها
  await p.evaluate(() => document.querySelectorAll('#convList [data-action="openConversation"]')[1]?.click());
  await wait(1200);
  const inMsgAfter = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.equal(inMsgAfter.trim(), '', 'حالة المساعد العابرة عبرت للمحادثة الثانية!');

  // 2) محافظة فارغة: موجّه اختيار عميلًا بلا ملخص
  await p.evaluate(() => document.querySelector('[data-view="orders"]')?.click());
  await wait(1000);
  await p.evaluate(() => {
    document.querySelector('#oGov').value = '';
    document.querySelector('#oName').value = 'عميل ناقص المحافظة';
    document.querySelector('#oPhone').value = '01012345678';
    document.querySelector('[data-action="makeSummary"]')?.click();
  });
  await wait(600);
  const oMsg = await p.evaluate(() => document.querySelector('#oMsg')?.textContent ?? '');
  assert.ok(oMsg.includes('اختر المحافظة'), 'موجّه اختيار المحافظة ظاهر: ' + oMsg);
  const summaryHtml = await p.evaluate(() => document.querySelector('#oSummary')?.innerHTML ?? '');
  assert.equal(summaryHtml, '', 'لا ملخص بلا محافظة');

  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة: ' + pageErrors.join(' | '));
  await p.close();
});
