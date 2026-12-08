import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 149 (واجهة): بطاقة المسودة تعرض الحقول المجمعة من المحادثة موسومة
// «مقترح غير مؤكد» مع تحذير ادعاء الدفع، ورسالة الإغلاق تشرح حجب التوجيه —
// التاجر يرى الوقائع المنقولة وحالتها قبل أي اعتماد. لقطة شاشة مرفقة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5557';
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

test('بطاقة المسودة: الحقول المجمعة مقترحات موسومة + تحذير ادعاء الدفع + رسالة الحجب', async () => {
  const base = `http://127.0.0.1:${port}`;
  const s = await repo.signup({ email: 'r149ui@x.test', password: 'test-only-password', businessName: 'متجر الواجهة' });
  const prod = await fetch(`${base}/api/tenants/${s.tenantId}/products`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` }, body: JSON.stringify({ title: 'تيشيرت قطني', price: 350, stock: 5 }) }).then((r) => r.json());
  assert.ok(prod.product?.id || prod.id, 'منتج قائم');
  const ch = await fetch(`${base}/api/tenants/${s.tenantId}/channels`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` }, body: JSON.stringify({ name: 'ويبهوك', simulation: true }) }).then((r) => r.json());
  const ep = `${base}/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`;
  const H = { 'content-type': 'application/json', authorization: `Bearer ${s.token}` };
  let n = 0;
  const turn = (body) => fetch(ep, { method: 'POST', headers: H, body: JSON.stringify({ customerName: 'عميل ويبهوك', body, eventId: 'ui-' + (++n), externalParticipant: 'wa_ui', sender: 'wa_ui' }) });
  await turn('عايز تيشيرت قطني ×2');
  const cid = (await (await fetch(`${base}/api/tenants/${s.tenantId}/inbox/conversations`, { headers: { authorization: `Bearer ${s.token}` } })).json()).conversations[0].id;
  await fetch(`${base}/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-assist`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${s.token}` }, body: '{}' });
  await turn('رقمي 01055556666');
  await turn('العنوان: شارع التحرير 12، الدقي، الدور الثالث، محافظة القاهرة');
  await turn('الدفع كاش عند الاستلام');
  await turn('خلاص حولتلك الفلوس');

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1200 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2) => { sessionStorage.setItem('wk_token', t1); sessionStorage.setItem('wk_tenant', t2); sessionStorage.setItem('wk_email', 'r149ui@x.test'); }, s.token, s.tenantId);
  await p.reload({ waitUntil: 'networkidle0' });
  await wait(1200);
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await wait(1000);
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
    rows.find((r) => r.textContent.includes('عميل ويبهوك'))?.click();
  });
  await wait(1200);
  await p.evaluate(() => document.querySelector('[data-action="salesAssist"]')?.click());
  await wait(1500);

  const card = await p.evaluate(() => document.querySelector('#quoteList')?.innerHTML ?? '');
  assert.ok(card.includes('مقترح من المحادثة'), 'ترويسة المقترحات ظاهرة');
  assert.ok(card.includes('غير مؤكد'), 'حالة «غير مؤكد» صريحة');
  assert.ok(card.includes('01055556666'), 'الهاتف الملتقط ظاهر');
  assert.ok(card.includes('القاهرة'), 'المحافظة الملتقطة ظاهرة');
  assert.ok(card.includes('كاش عند الاستلام'), 'طريقة الدفع معربة');
  assert.ok(card.includes('شارع التحرير'), 'العنوان الملتقط ظاهر');
  assert.ok(card.includes('ادعاء غير موثّق'), 'تحذير ادعاء الدفع ظاهر');
  const inMsg = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.ok(inMsg.includes('ادعاء دفع'), 'رسالة الحجب تشرح السبب للتاجر');
  // الهروب: حقن HTML في اسم العميل عبر التجميع لا يُنفَّذ
  await turn('اسمي <b>اختراق</b>');
  await p.evaluate(() => document.querySelector('[data-action="salesAssist"]')?.click());
  await wait(1500);
  const injected = await p.evaluate(() => document.querySelector('#quoteList b') !== null && [...document.querySelectorAll('#quoteList b')].some((b) => b.textContent === 'اختراق'));
  assert.equal(injected, false, 'لا HTML خام من حقول مجمعة');
  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة');

  await p.screenshot({ path: '/downloads/round149-quote-collected.png', fullPage: false });
});
