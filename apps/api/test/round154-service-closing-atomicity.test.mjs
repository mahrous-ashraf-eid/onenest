import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 154 (مراجعة 153 — تقدم مُثبت جزئي + طلب إغلاق حدين):
// (ط) كاتب شروط الخدمة (updateProduct) لا يتقاسم قفل الحجز الاستشاري — قراءة
//     المنتج←إدراج الحجز تبقى عرضة للسباق. الإغلاق: الكاتب نفسه يأخذ قفل
//     'book:' فينتظر أي التزام جارٍ، والالتزام ينتظره — تسلسل فعلي لا تخطيطي.
// (ط2) انترلیف المراجع حرفيًا: كاتب يحمل القفل بتغيير سعر غير ملتزم به +
//     التزام حجز متزامن بشروط معروضة قديمة — الالتزام ينتظر ثم 409
//     terms_changed بلا أي كتابة.
// (ي) رقم هاتف أحدث يخالف العرض المعلق = تفاصيل متغيرة: عرض متجدد مسجل
//     بالرقم الحالي قبل أي موافقة جديدة — لا توجيه صامت على تفاصيل مغايرة.
// (ي2) رسالة تأكيد تحمل رقمًا مغايرًا للمعروض لا تُوجَّه — عرض متجدد أولًا.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5563';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, browser;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });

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
async function scene(email, { simulation = true } = {}) {
  const s = await (await post('/api/signup', { email, password: 'password123', businessName: 'عيادة' })).json();
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 }, s.token)).json();
  const pid = prod.product?.id || prod.id;
  await post(`/api/tenants/${s.tenantId}/services/${pid}/availability`, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) }, s.token);
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'قناة', simulation }, s.token)).json();
  const turn = (body) => simulation
    ? post(`/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`, { customerName: 'عميل', body, eventId: 'r154-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, s.token)
    : post(`/api/channels/${ch.channel.id}/inbound`, { customerName: 'عميل', body, eventId: 'r154-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, null, { 'x-channel-key': ch.secret });
  const convId = async () => {
    const convs = (await (await call(`/api/tenants/${s.tenantId}/inbox/conversations`, { headers: { authorization: `Bearer ${s.token}` } })).json()).conversations;
    return (convs.find((cv) => cv.customerName === 'عميل') || convs[0]).id;
  };
  const assist = async () => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${await convId()}/booking-assist`, {}, s.token)).json();
  const state = async () => ({
    bookings: (await pools.adminPool.query('select id, phone, starts_at as sa from bookings where tenant_id = $1 order by created_at', [s.tenantId])).rows,
    pres: (await pools.adminPool.query('select kind, phone, price::float8 p, duration_minutes d, starts_at as sa from booking_presentations where tenant_id = $1 order by created_at', [s.tenantId])).rows,
  });
  return { s, pid, ch, turn, assist, state };
}

test('(ط) كاتب السعر يتقاسم قفل الحجز: يُحجب حتى يلتزم حامل القفل', async () => {
  const { s, pid } = await scene(`r154a-${Math.random()}@x.com`);
  const client = await pools.adminPool.connect();
  await client.query('begin');
  // حامل القفل ينمذج التزام حجز جارٍ (نفس مفتاح _createBookingCore)
  await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + s.tenantId + ':' + pid]);
  let settled = false;
  const upd = call(`/api/tenants/${s.tenantId}/products/${pid}`, { method: 'PATCH', body: JSON.stringify({ price: 999,durationMinutes:45,expected:{price:200,durationMinutes:30} }), headers: { authorization: `Bearer ${s.token}` } })
    .then((r) => { settled = true; return r.json(); });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(settled, false, 'كاتب الشروط يجب أن ينتظر قفل الحجز — لا كتابة متزامنة مع فحص+إدراج');
  await client.query('commit');
  client.release();
  const out = await upd;
  assert.equal(Number(out.product?.price), 999, 'بعد تحرر القفل يطبَّق السعر');assert.equal(out.product.durationMinutes,45);
});

test('(ط2) كاتب يحمل القفل بتغيير غير ملتزم + التزام حجز متزامن: ينتظر ثم 409 بلا كتابة', async () => {
  const { s, pid, ch, turn, assist, state } = await scene(`r154b-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  const a0 = await assist();
  const offerId = a0.offer.id;
  const slot = a0.offer.slots[0];
  const convId = (await pools.adminPool.query('select id from conversations where tenant_id = $1', [s.tenantId])).rows[0].id;
  const client = await pools.adminPool.connect();
  await client.query('begin');
  await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + s.tenantId + ':' + pid]);
  await client.query('update products set price = 999 where tenant_id = $1 and id = $2', [s.tenantId, pid]);
  let settled = false;
  const commit = repo.channelInboundInternal(s.tenantId, ch.channel.id, {
    type: 'booking', offerId, startsAt: slot.startsAt, customerName: 'عميل', phone: '01055556666',
    conversationId: convId, sender: 'wa_7', eventId: 'r154-race-' + Math.random(),
    expect: { price: 200, durationMinutes: 30 },
  }).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(settled, false, 'الالتزام ينتظر الكاتب تحت القفل نفسه — لا قراءة متسابقة');
  await client.query('commit');
  client.release();
  const out = await commit;
  assert.equal(out.error, 409, JSON.stringify(out));
  assert.equal(out.code, 'terms_changed', 'بعد التزام الكاتب: الشروط الحية لا تطابق المعروض');
  assert.equal((await state()).bookings.length, 0, 'لا حجز على شروط ما قبل الكاتب');
});

test('(ي) رقم أحدث يخالف العرض المعلق: عرض متجدد بالرقم الحالي قبل الموافقة', async () => {
  const { turn, assist, state } = await scene(`r154c-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01011111111');
  await assist();
  await turn('الخانة الأولى');
  const a1 = await assist();
  assert.equal(a1.closing?.stage, 'awaiting_booking_confirm');
  assert.equal((await state()).pres[0].phone, '01011111111', 'العرض يسجل الهاتف المعروض');
  // تصحيح الرقم أثناء عرض معلق: لا يكفي «الأحدث يغلب» صامتًا — عرض متجدد أولًا
  await turn('آسف، الرقم الصح 01099998888');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'details_changed_represented', JSON.stringify(a2.closing));
  assert.equal((await state()).bookings.length, 0, 'لا حجز على تفاصيل مغايرة');
  const pres = (await state()).pres;
  assert.equal(pres.length, 2, 'عرض متجدد مسجل');
  assert.equal(pres[1].phone, '01099998888', 'العرض المتجدد بالرقم الأحدث');
  // موافقة جديدة على العرض المتجدد تحجز بالرقم الأحدث
  await turn('تمام، أكد');
  const a3 = await assist();
  assert.equal(a3.closing?.stage, 'booking_created', JSON.stringify(a3.closing));
  assert.equal((await state()).bookings[0].phone, '01099998888');
});

test('(ي2) تأكيد يحمل رقمًا مغايرًا للمعروض لا يُوجَّه — عرض متجدد أولًا', async () => {
  const { turn, assist, state } = await scene(`r154d-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01011111111');
  await assist();
  await turn('الخانة الأولى');
  const a1 = await assist();
  assert.equal(a1.closing?.stage, 'awaiting_booking_confirm');
  // «أكد» تحمل رقمًا مغايرًا: الموافقة كانت على ملخص برقم آخر — لا توجيه صامت
  await turn('ماشي أكد، ورقمي 01099998888');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'details_changed_represented', JSON.stringify(a2.closing));
  assert.equal((await state()).bookings.length, 0, 'لا توجيه على تفاصيل مغايرة');
  assert.equal((await state()).pres.length, 2, 'عرض متجدد بالرقم الجديد');
  await turn('تمام، أكد');
  const a3 = await assist();
  assert.equal(a3.closing?.stage, 'booking_created', JSON.stringify(a3.closing));
  assert.equal((await state()).bookings[0].phone, '01099998888');
});

test('واجهة مرحلة تغيّر التفاصيل: ملخص موسوم mock يذكر الرقم الأحدث', async () => {
  const { s, turn, assist } = await scene(`r154e-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01011111111');
  await assist();
  await turn('الخانة الأولى');
  await assist();
  await turn('آسف، الرقم الصح 01099998888');
  // لا assist هنا: أول تشغيل من الواجهة هو الذي يُنتج مرحلة إعادة العرض
  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1000 });
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2) => { sessionStorage.setItem('wk_token', t1); sessionStorage.setItem('wk_tenant', t2); sessionStorage.setItem('wk_email', 'r154e@x.test'); }, s.token, s.tenantId);
  await p.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1200));
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await new Promise((r) => setTimeout(r, 1200));
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
    (rows[0] || null)?.click();
  });
  await new Promise((r) => setTimeout(r, 1500));
  await p.evaluate(() => document.querySelector('[data-action="bookingAssist"]')?.click());
  await new Promise((r) => setTimeout(r, 1500));
  const stage = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.ok(stage.includes('تفاصيل العرض'), 'وسم مرحلة تغيّر التفاصيل: ' + stage);
  assert.ok(!stage.includes('clb'), 'لا مفاتيح خام');
  // إعادة فتح المحادثة لتحميل اقتراح الرسالة المحدَّث (ملخص إعادة العرض الفعلي)
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
    (rows[0] || null)?.click();
  });
  await new Promise((r) => setTimeout(r, 1500));
  const msgs = await p.evaluate(() => document.querySelector('#msgList')?.textContent ?? '');
  assert.ok(msgs.includes('01099998888'), 'الملخص المعاد عرضه يذكر الرقم الأحدث: ' + msgs.slice(0, 400));
  assert.ok(msgs.includes('mock') || msgs.includes('محاكاة'), 'موسوم محاكاة');
  await p.screenshot({ path: '/downloads/round154-details-changed.png', fullPage: false });
  await p.close();
});
