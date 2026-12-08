import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 151 (مراجعة 150): فصل المدخل — قناة المحاكاة ليست قناة خارجية قابلة
// للاستخدام. يثبت: لا سرّ يُسلَّم لها ونقطة الويبهوك ترفضها بأي مفتاح (ولا
// يُخزَّن شيء)؛ بابها الوحيد simulate-inbound بجلسة التاجر موسوم ويرفض القنوات
// الحقيقية والمستأجر الغريب؛ حلقة الإغلاق كاملة عبر الباب المحلي؛ قناة
// webhook-inbound العامة بمفتاحها تعمل كما كانت (لا تغيير للعملاء القائمين).
// واجهة: عنوان قسم الربط لم يعد يسمي الكل «حقيقية»، ومربع المحاكاة مربوط
// بملصقه، وإنشاء محاكاة لا يعرض صندوق سرّ — لقطة مرفقة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5559';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, browser;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(new Repo(pools));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); server.closeAllConnections?.(); server.close(); await pools.stop(); });

let ev = 0;
async function scene(email) {
  const s = await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json();
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت قطني', price: 350, stock: 5 }, s.token)).json();
  const sim = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'محاكاة', simulation: true }, s.token)).json();
  const real = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'موقعي' }, s.token)).json();
  return { s, pid: prod.product?.id || prod.id, sim, real };
}

test('السياج: محاكاة بلا سرّ ولا مدخل خارجي؛ الباب المحلي موسوم ومقيد؛ العامة كما كانت', async () => {
  const { s, sim, real } = await scene(`r151a-${Math.random()}@x.com`);
  assert.equal(sim.secret, null, 'قناة المحاكاة لا تُسلَّم سرًا');
  assert.equal(sim.channel.kind, 'local-simulation');
  assert.equal(real.channel.kind, 'webhook-inbound');
  assert.ok(real.secret && real.secret.startsWith('whk_'), 'القناة العامة تُسلَّم سرّها كما كانت');

  const simEp = `/api/channels/${sim.channel.id}/inbound`;
  for (const h of [{}, { 'x-channel-key': 'whk_fabricated' }]) {
    const r = await post(simEp, { customerName: 'خارجي', body: 'عايز تيشيرت', eventId: 'ext-' + (++ev) }, null, h);
    assert.equal(r.status, 401, 'لا مدخل خارجي للمحاكاة');
  }
  assert.equal((await pools.adminPool.query('select count(*) n from conversations where tenant_id = $1', [s.tenantId])).rows[0].n, '0', 'لا شيء يُخزَّن من الخارج');

  const simIn = `/api/tenants/${s.tenantId}/channels/${sim.channel.id}/simulate-inbound`;
  const ok = await (await post(simIn, { customerName: 'عميل', body: 'مرحبا', eventId: 'sim-' + (++ev), externalParticipant: 'wa_1', sender: 'wa_1' }, s.token)).json();
  assert.equal(ok.simulated, true, 'موسوم محاكاة');
  assert.equal(ok.mock, true, 'موسوم mock');
  const noAuth = await post(simIn, { customerName: 'عميل', body: 'x', eventId: 'sim-' + (++ev) });
  assert.equal(noAuth.status, 401, 'الباب المحلي يتطلب جلسة');
  const other = await (await post('/api/signup', { email: `r151b-${Math.random()}@x.com`, password: 'password123', businessName: 'آخر' })).json();
  const cross = await post(simIn, { customerName: 'عميل', body: 'x', eventId: 'sim-' + (++ev) }, other.token);
  assert.equal(cross.status, 404, 'مستأجر غريب 404 موحد');
  const onReal = await post(`/api/tenants/${s.tenantId}/channels/${real.channel.id}/simulate-inbound`, { customerName: 'عميل', body: 'x', eventId: 'sim-' + (++ev) }, s.token);
  assert.equal(onReal.status, 400, 'الباب المحلي يرفض القناة الحقيقية');

  // القناة العامة بمفتاحها: تعمل كما كانت بالضبط
  const rp = await post(`/api/channels/${real.channel.id}/inbound`, { customerName: 'عميل حقيقي', body: 'السلام عليكم', eventId: 'real-' + (++ev) }, null, { 'x-channel-key': real.secret });
  assert.equal(rp.status, 201, 'مدخل الويبهوك العام لم يتغير');
});

test('حلقة الإغلاق كاملة عبر الباب المحلي: نية ← حقول ← تأكيدان ← أوردر مؤكد', async () => {
  const { s, pid, sim } = await scene(`r151c-${Math.random()}@x.com`);
  const simIn = `/api/tenants/${s.tenantId}/channels/${sim.channel.id}/simulate-inbound`;
  const turn = (body) => post(simIn, { customerName: 'عميل', body, eventId: 'loop-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_9', sender: 'wa_9' }, s.token);
  const assist = async (cid) => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-assist`, {}, s.token)).json();
  await turn('عايز تيشيرت قطني ×2');
  const cid = (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json()).conversations[0].id;
  await assist(cid);
  await turn('اسمي محمود والدفع كاش عند الاستلام');
  await turn('رقمي 01055556666');
  await turn('العنوان: شارع التحرير 12، الدقي، الدور الثالث، محافظة القاهرة');
  await turn('اسمي محمود');
  await assist(cid);
  await turn('تمام، أكد الطلب');
  const a1 = await assist(cid);
  assert.equal(a1.closing?.stage, 'order_created', JSON.stringify(a1.closing));
  await turn('تمام، موافق على الشروط');
  const a2 = await assist(cid);
  assert.equal(a2.closing?.stage, 'confirmed', JSON.stringify(a2.closing));
  const o = (await pools.adminPool.query('select status, source_quote_id q, shopper_handle h from orders where tenant_id = $1', [s.tenantId])).rows[0];
  assert.notEqual(o.status, 'summary');
  assert.equal(o.q, a1.quote.id);
  assert.equal(o.h, 'wa_9');
  const pres = (await pools.adminPool.query('select count(*) n from channel_terms_presentations where tenant_id = $1', [s.tenantId])).rows[0].n;
  assert.equal(pres, '1', 'عرض واحد مسجل');
});

test('واجهة الربط: عنوان شامل، مربع محاكاة مربوط، إنشاء محاكاة بلا صندوق سرّ', async () => {
  const { s } = await scene(`r151d-${Math.random()}@x.com`);
  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1000 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2) => { sessionStorage.setItem('wk_token', t1); sessionStorage.setItem('wk_tenant', t2); sessionStorage.setItem('wk_email', 'r151d@x.test'); }, s.token, s.tenantId);
  await p.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1200));
  await p.evaluate(() => document.querySelector('[data-view="linking"]')?.click());
  await new Promise((r) => setTimeout(r, 1000));
  const head = await p.evaluate(() => document.querySelector('#view-linking h2')?.textContent ?? '');
  assert.ok(!head.includes('(حقيقية)'), 'العنوان لم يعد يسمي الكل حقيقية');
  assert.ok(head.includes('محاكاة'), 'العنوان يذكر المحاكاة');
  const assoc = await p.evaluate(() => {
    const cb = document.querySelector('#chSim');
    const lb = document.querySelector('label[for="chSim"]');
    return { cb: !!cb, lb: !!lb && lb.textContent.includes('محاكاة'), type: cb && cb.type };
  });
  assert.deepEqual(assoc, { cb: true, lb: true, type: 'checkbox' }, 'مربع المحاكاة مربوط بملصقه');
  // قائمة القنوات: وسم المحاكاة ظاهر
  const list = await p.evaluate(() => document.querySelector('#channelList')?.innerHTML ?? '');
  assert.ok(list.includes('محاكاة محلية'), 'وسم المحاكاة في القائمة');
  // إنشاء قناة محاكاة من الواجهة: لا صندوق سرّ
  await p.evaluate(() => { document.querySelector('#chName').value = 'محاكاة واجهة'; document.querySelector('#chSim').checked = true; });
  await p.evaluate(() => document.querySelector('[data-action="createChannel"]')?.click());
  await new Promise((r) => setTimeout(r, 1200));
  const secretBox = await p.evaluate(() => document.querySelector('#chSecret')?.textContent ?? '');
  assert.ok(secretBox.includes('لا مفتاح لها'), 'إنشاء المحاكاة لا يعرض سرًا');
  assert.ok(!/whk_/.test(secretBox), 'لا سرّ في العرض');
  const createdMsg = await p.evaluate(() => document.querySelector('#chMsg')?.textContent ?? '');
  assert.ok(!createdMsg.includes('المفتاح يظهر'), 'رسالة نجاح المحاكاة لا تطلب نسخ مفتاح غير موجود');
  const cbPos = await p.evaluate(() => {
    const cb = document.querySelector('#chSim').getBoundingClientRect();
    const lb = document.querySelector('label[for="chSim"]').getBoundingClientRect();
    return { sameLine: Math.abs(cb.top - lb.top) < 20, near: Math.abs(cb.left - lb.right) < 40 || Math.abs(lb.left - cb.right) < 40 };
  });
  assert.ok(cbPos.sameLine && cbPos.near, 'المربع وملصقه على سطر واحد متجاورين');
  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة');
  await p.screenshot({ path: '/downloads/round151-linking-sim.png', fullPage: false });
});
