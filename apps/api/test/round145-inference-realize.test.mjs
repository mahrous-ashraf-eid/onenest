import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 145 (مراجعة 142) + متابعة مراجعة 145/146: تحقيق مسودات الاستدلال بلا
// إعادة إدخال — زر «استخدام في أوردر/حجز جديد» يملأ النموذج اليدوي من المسودة
// (منتج/كمية/اسم عميل)، والمسار الحتمي (ملخص الخادم / محرك الخانات والبوابات)
// يحسب ويتحقق. المسودة نفسها لا تنشئ شيئًا.
// متابعة: التعبئة تمسح أي ملخص أوردر سابق (يُحسب من جديد)، وكاش منتجات قديم لا
// يخفي زر مسودة صالحة — التحقق من التوفر طازج عند الضغط لا عند العرض.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5551';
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

test('مسودتا الاستدلال تملآن النماذج بلا إعادة إدخال، بمسح الملخص القديم وبلا حجب من الكاش', async () => {
  const s = await repo.signup({ email: 'realize@x.test', password: 'test-only-password', businessName: 'متجر التحقيق' });
  const u = await repo.userByToken(s.token);
  u._sessionHash = tokenHash(s.token); u.sigTenant = s.tenantId;
  u.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const goods = await repo.addProduct(u, s.tenantId, { title: 'شنطة جلد', price: 100, stock: 5 });
  const svc = await repo.addProduct(u, s.tenantId, { title: 'قص شعر', price: 50, kind: 'service', durationMinutes: 30 });
  const c1 = await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل أول', body: 'عايز شنطة جلد ×2', eventId: 'rz-ev-1' });
  const c2 = await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل ثانٍ', body: 'عايز أحجز قص شعر', eventId: 'rz-ev-2' });
  const r1 = await repo.runConversationInference(u, s.tenantId, c1.conversationId);
  assert.equal(r1.run?.action, 'quote_draft', 'استدلال البضاعة مسودة عرض سعر: ' + JSON.stringify(r1).slice(0, 200));
  const r2 = await repo.runConversationInference(u, s.tenantId, c2.conversationId);
  assert.equal(r2.run?.action, 'booking_offer', 'استدلال الخدمة عرض حجز: ' + JSON.stringify(r2).slice(0, 200));

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2, t3) => {
    sessionStorage.setItem('wk_token', t1);
    sessionStorage.setItem('wk_tenant', t2);
    sessionStorage.setItem('wk_email', t3);
  }, s.token, s.tenantId, 'realize@x.test');
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(1200);

  const openConvByName = async (name) => {
    await p.evaluate((n) => {
      const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
      rows.find((r) => r.textContent.includes(n))?.click();
    }, name);
    await wait(1300);
  };
  const gotoInbox = async () => {
    await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
    await wait(1000);
  };

  // 1) مسودة عرض السعر → نموذج الأوردر: منتج + كمية + اسم العميل
  await gotoInbox();
  await openConvByName('عميل أول');
  assert.equal(await p.evaluate(() => !!document.querySelector('[data-action="infToOrder"]')),
    true, 'زر «استخدام في أوردر جديد» ظاهر على مسودة العرض');
  await p.evaluate(() => document.querySelector('[data-action="infToOrder"]')?.click());
  await wait(1500);
  const orderState = await p.evaluate(() => ({
    viewVisible: !document.querySelector('#view-orders')?.classList.contains('hidden'),
    product: document.querySelector('#oProduct')?.value,
    qty: document.querySelector('#oQty')?.value,
    name: document.querySelector('#oName')?.value,
  }));
  assert.equal(orderState.viewVisible, true, 'عرض الأوردرات ظاهر');
  assert.equal(orderState.product, goods.product.id, 'المنتج معبّأ من المسودة');
  assert.equal(orderState.qty, '2', 'الكمية معبّأة من المسودة');
  assert.equal(orderState.name, 'عميل أول', 'اسم العميل معبّأ من المحادثة');

  // 2) احسب ملخصًا، ثم املأ من المسودة مجددًا — الملخص القديم يُمسح فورًا
  await p.evaluate(() => {
    const gov = document.querySelector('#oGov');
    gov.value = [...gov.options].find((o) => o.value)?.value || '';
    document.querySelector('#oPhone').value = '01012345678';
    document.querySelector('[data-action="makeSummary"]')?.click();
  });
  await wait(1800);
  assert.ok((await p.evaluate(() => document.querySelector('#oSummary')?.innerHTML ?? '')).length > 0,
    'ملخص الأوردر محسوب');
  await gotoInbox();
  await openConvByName('عميل أول');
  await p.evaluate(() => document.querySelector('[data-action="infToOrder"]')?.click());
  await wait(1500);
  assert.equal(await p.evaluate(() => document.querySelector('#oSummary')?.innerHTML ?? ''),
    '', 'الملخص القديم مُسح عند التعبئة');
  assert.equal(await p.evaluate(() => document.querySelector('#oQty')?.value), '2', 'التعبئة الثانية سليمة');

  // 3) كاش منتجات قديم لا يخفي زر مسودة صالحة: منتج + رسالة + استدلال يُضافون
  //    خادميًا بعد تحميل الصفحة، والواجهة تتحدث بلا إعادة تحميل
  const goods2 = await repo.addProduct(u, s.tenantId, { title: 'محفظة جلد', price: 60, stock: 3 });
  const c3 = await repo.simulateInbound(u, s.tenantId, { customerName: 'عميل ثالث', body: 'عايز محفظة جلد', eventId: 'rz-ev-3' });
  const r3 = await repo.runConversationInference(u, s.tenantId, c3.conversationId);
  assert.equal(r3.run?.action, 'quote_draft', 'استدلال المنتج الجديد مسودة عرض سعر');
  await gotoInbox();
  await openConvByName('عميل ثالث');
  assert.equal(await p.evaluate(() => !!document.querySelector('[data-action="infToOrder"]')),
    true, 'زر المسودة ظاهر رغم كاش المنتجات القديم');
  await p.evaluate(() => document.querySelector('[data-action="infToOrder"]')?.click());
  await wait(1500);
  assert.equal(await p.evaluate(() => document.querySelector('#oProduct')?.value),
    goods2.product.id, 'المنتج الجديد معبّأ بعد تحقق طازج');
  const goneMsg = await p.evaluate(() => document.querySelector('#oMsg')?.textContent ?? '');
  assert.ok(!goneMsg.includes('لم تعد متاحة'), 'لا رسالة اختفاء زائفة: ' + goneMsg);

  // 4) عرض الحجز → نموذج الحجز: خدمة + اسم العميل
  await gotoInbox();
  await openConvByName('عميل ثانٍ');
  assert.equal(await p.evaluate(() => !!document.querySelector('[data-action="infToBooking"]')),
    true, 'زر «استخدام في حجز جديد» ظاهر على عرض الحجز');
  await p.evaluate(() => document.querySelector('[data-action="infToBooking"]')?.click());
  await wait(1800);
  const bookState = await p.evaluate(() => ({
    viewVisible: !document.querySelector('#view-bookings')?.classList.contains('hidden'),
    service: document.querySelector('#bkServiceSel')?.value,
    name: document.querySelector('#bkName')?.value,
  }));
  assert.equal(bookState.viewVisible, true, 'عرض الحجوزات ظاهر');
  assert.equal(bookState.service, svc.product.id, 'الخدمة معبّأة من المسودة');
  assert.equal(bookState.name, 'عميل ثانٍ', 'اسم العميل معبّأ من المحادثة');

  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة: ' + pageErrors.join(' | '));
  await p.close();
});
