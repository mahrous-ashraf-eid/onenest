import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 152: إغلاق الخدمة — موازاة إغلاق البيع (149-151) لمسار الحجز. يثبت:
// اختيار خانة معروضة بعينها يُسجَّل عرضًا إلحاقيًا (107 booking_presentations)
// والموافقة الصريحة اللاحقة من المتسوق نفسه تُوجَّه لمسار حجز القناة حرفيًا؛
// بلا عرض مسجل لا إنشاء؛ نفس الرسالة لا تختار وتؤكد؛ تجدد العرض يُتقادم
// الموافقة ويفرض اختيارًا جديدًا؛ ادعاء الدفع يحجب؛ القناة الحقيقية تُرفض
// (not_simulation_channel)؛ تعارض السعة لحظة الإنشاء يفشل بصدق؛ الإعادة بلا
// حجز مكرر. واجهة: رسائل مراحل الإغلاق في الوارد + قائمة القنوات لا تعرض نقطة
// خارجية لقناة المحاكاة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5560';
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
  const tzr = await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  assert.equal(tzr.status, 200, 'تأكيد المنطقة الزمنية');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 }, s.token)).json();
  const pid = prod.product?.id || prod.id;
  const av = await post(`/api/tenants/${s.tenantId}/services/${pid}/availability`, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) }, s.token);
  assert.equal(av.status, 200, 'إتاحة الخدمة');
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'قناة', simulation }, s.token)).json();
  const simIn = `/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`;
  const extEp = `/api/channels/${ch.channel.id}/inbound`;
  const turn = (body) => simulation
    ? post(simIn, { customerName: 'عميل', body, eventId: 'r152-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, s.token)
    : post(extEp, { customerName: 'عميل', body, eventId: 'r152-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, null, { 'x-channel-key': ch.secret });
  const convId = async () => {
    const convs = (await (await call(`/api/tenants/${s.tenantId}/inbox/conversations`, { headers: { authorization: `Bearer ${s.token}` } })).json()).conversations;
    const c1 = convs.find((cv) => cv.customerName === 'عميل') || convs[0];
    return c1.id;
  };
  const assist = async () => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${await convId()}/booking-assist`, {}, s.token)).json();
  const counts = async () => ({
    bookings: (await pools.adminPool.query('select count(*) n from bookings where tenant_id = $1', [s.tenantId])).rows[0].n,
    pres: (await pools.adminPool.query('select count(*) n from booking_presentations where tenant_id = $1', [s.tenantId])).rows[0].n,
  });
  return { s, pid, ch, turn, assist, counts, convId };
}

test('حلقة إغلاق الخدمة كاملة عبر الباب المحلي: نية ← عرض ← اختيار ← عرض مسجل ← موافقة ← حجز', async () => {
  const { s, turn, assist, counts } = await scene(`r152a-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  const a0 = await assist();
  assert.ok(a0.offer && a0.offer.slots.length >= 1, JSON.stringify(a0));
  assert.equal(a0.closing, null, 'لا إغلاق من رسالة النية');
  await turn('الخانة الأولى');
  const a1 = await assist();
  assert.equal(a1.closing?.stage, 'awaiting_booking_confirm', JSON.stringify(a1.closing));
  assert.equal((await counts()).pres, '1', 'عرض واحد مسجل');
  assert.equal((await counts()).bookings, '0', 'لا حجز قبل الموافقة');
  await turn('تمام، أكد');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'booking_created', JSON.stringify(a2.closing));
  const b = (await pools.adminPool.query(
    'select status, source_offer_id q, shopper_handle h, phone p from bookings where tenant_id = $1', [s.tenantId])).rows[0];
  assert.equal(b.q, a1.offer?.id || a0.offer.id, 'نسب العرض');
  assert.equal(b.h, 'wa_7', 'ربط مُرسِل');
  assert.equal(b.p, '01055556666', 'الهاتف من سجل المحادثة');
  // إعادة تشغيل المساعد بلا رسالة جديدة: توجيه مكرر بلا أثر — حجز واحد فقط
  const a3 = await assist();
  assert.equal(a3.closing?.stage, 'booked', JSON.stringify(a3.closing));
  assert.equal((await counts()).bookings, '1', 'لا حجز مكرر');
});

test('الحدود: قناة حقيقية تُرفض؛ بلا اختيار لا عرض؛ نفس الرسالة لا تؤكد؛ التجدد يُتقادم؛ ادعاء الدفع يحجب؛ السعة تفشل بصدق', async () => {
  // (أ) قناة حقيقية: العرض والاختيار يعملان، والتأكيد يُرفض not_simulation_channel
  const real = await scene(`r152b-${Math.random()}@x.com`, { simulation: false });
  await real.turn('عايز أحجز كشف، رقمي 01055556666');
  await real.assist();
  await real.turn('الخانة الأولى');
  const rPres = await real.assist();
  // 108 (مراجعة 152هـ): لا سجل عرض تركيبي قبل بوابة المحاكاة — الرفض أولًا
  assert.equal(rPres.closing?.stage, 'not_simulation_channel', JSON.stringify(rPres.closing));
  assert.equal((await real.counts()).pres, '0', 'لا سجل تركيبي على قناة حقيقية');
  await real.turn('تمام، أكد');
  const rConf = await real.assist();
  assert.equal(rConf.closing?.stage, 'not_simulation_channel', JSON.stringify(rConf.closing));
  assert.equal((await real.counts()).bookings, '0', 'لا حجز على قناة حقيقية');

  // (ب) تأكيد عام بلا خانة مختارة: لا عرض ولا إنشاء
  const g = await scene(`r152c-${Math.random()}@x.com`);
  await g.turn('عايز أحجز كشف، رقمي 01055556666');
  await g.assist();
  await g.turn('تمام، أكد');
  const gA = await g.assist();
  assert.equal(gA.closing?.stage, 'awaiting_slot_choice', JSON.stringify(gA.closing));
  assert.equal((await g.counts()).pres, '0');
  assert.equal((await g.counts()).bookings, '0');

  // (ج) نفس الرسالة لا تختار وتؤكد: اختيار+تأكيد في رسالة واحدة يسجل العرض فقط
  const h = await scene(`r152d-${Math.random()}@x.com`);
  await h.turn('عايز أحجز كشف، رقمي 01055556666');
  await h.assist();
  await h.turn('الخانة الأولى وأكد');
  const hA = await h.assist();
  assert.equal(hA.closing?.stage, 'awaiting_booking_confirm', 'الرسالة الواحدة تسجل العرض ولا تؤكده');
  assert.equal((await h.counts()).bookings, '0');

  // (د) تجدد العرض بين العرض والموافقة: الموافقة القديمة متقادمة — اختيار جديد
  const k = await scene(`r152e-${Math.random()}@x.com`);
  await k.turn('عايز أحجز كشف، رقمي 01055556666');
  await k.assist();
  await k.turn('الخانة الأولى');
  await k.assist();
  assert.equal((await k.counts()).pres, '1');
  await k.turn('عايز أحجز كشف من تاني'); // يسمي الخدمة صراحة = طلب جديد يُخضع العرض
  await k.assist();
  await k.turn('تمام، أكد');
  const kA = await k.assist();
  assert.equal(kA.closing?.stage, 'offer_changed_represented', JSON.stringify(kA.closing));
  assert.equal((await k.counts()).bookings, '0', 'لا حجز على عرض متقادم');

  // (هـ) ادعاء الدفع يحجب الإنشاء حتى بعد عرض مسجل
  const m = await scene(`r152f-${Math.random()}@x.com`);
  await m.turn('عايز أحجز كشف، رقمي 01055556666');
  await m.assist();
  await m.turn('الخانة الأولى');
  await m.assist();
  await m.turn('حولت الفلوس فودافون');
  const mA = await m.assist();
  assert.equal(mA.closing?.stage, 'blocked_payment_claim', JSON.stringify(mA.closing));
  assert.equal((await m.counts()).bookings, '0');

  // (و) سعة الخانة الواحدة: محادثتان تؤكدان نفس الخانة — الثانية تفشل بصدق
  const cap = await scene(`r152g-${Math.random()}@x.com`);
  const shopper2 = `/api/tenants/${cap.s.tenantId}/channels/${cap.ch.channel.id}/simulate-inbound`;
  const turn2 = (body) => post(shopper2, { customerName: 'عميلة تانية', body, eventId: 'r152g2-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_8', sender: 'wa_8' }, cap.s.token);
  const assist2 = async () => {
    const convs = (await (await call(`/api/tenants/${cap.s.tenantId}/inbox/conversations`, { headers: { authorization: `Bearer ${cap.s.token}` } })).json()).conversations;
    const c2 = convs.find((cv) => cv.customerName === 'عميلة تانية');
    assert.ok(c2, 'محادثة المتسوقة الثانية موجودة');
    return (await post(`/api/tenants/${cap.s.tenantId}/inbox/conversations/${c2.id}/booking-assist`, {}, cap.s.token)).json();
  };
  await cap.turn('عايز أحجز كشف، رقمي 01055556666');
  await cap.assist();
  await cap.turn('الخانة الأولى');
  const capPres = await cap.assist();
  assert.equal(capPres.closing?.stage, 'awaiting_booking_confirm');
  await turn2('عايزة أحجز كشف، رقمي 01099998888');
  await assist2();
  await turn2('الخانة الأولى');
  await assist2();
  await cap.turn('تمام، أكد');
  const cap1 = await cap.assist();
  assert.equal(cap1.closing?.stage, 'booking_created', JSON.stringify(cap1.closing));
  await turn2('تمام، أكد');
  const cap2 = await assist2();
  assert.equal(cap2.closing?.stage, 'create_failed', JSON.stringify(cap2.closing));
  assert.equal(cap2.closing?.code, 409, 'تعارض سعة صادق');
  assert.equal((await cap.counts()).bookings, '1', 'حجز واحد فقط للخانة');
});

test('الواجهة: مراحل إغلاق الحجز في الوارد + قائمة القنوات لا تعرض نقطة خارجية للمحاكاة', async () => {
  const { s, turn, assist } = await scene(`r152h-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  await assist();
  await turn('الخانة الأولى');
  await assist();
  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1000 });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e)));
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2) => { sessionStorage.setItem('wk_token', t1); sessionStorage.setItem('wk_tenant', t2); sessionStorage.setItem('wk_email', 'r152h@x.test'); }, s.token, s.tenantId);
  await p.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1200));
  // الربط: قناة المحاكاة تعرض الباب المحلي لا نقطة خارجية
  await p.evaluate(() => document.querySelector('[data-view="linking"]')?.click());
  await new Promise((r) => setTimeout(r, 1000));
  const listHtml = await p.evaluate(() => document.querySelector('#channelList')?.innerHTML ?? '');
  assert.ok(listHtml.includes('باب محلي'), 'قناة المحاكاة تعرض وسم الباب المحلي');
  const simRow = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#channelList .row')];
    const sim = rows.find((r) => r.textContent.includes('محاكاة محلية'));
    return sim ? sim.innerHTML : '';
  });
  assert.ok(!simRow.includes('/api/channels/'), 'لا نقطة خارجية في صف المحاكاة');
  // الوارد: فتح المحادثة وتشغيل مساعد الحجز — رسالة مرحلة الإغلاق
  await p.evaluate(() => document.querySelector('[data-view="inbox"]')?.click());
  await new Promise((r) => setTimeout(r, 1200));
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#convList [data-action="openConversation"]')];
    (rows[0] || null)?.click();
  });
  await new Promise((r) => setTimeout(r, 1500));
  await p.evaluate(() => document.querySelector('[data-action="bookingAssist"]')?.click());
  await new Promise((r) => setTimeout(r, 1500));
  const msg = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.ok(msg.includes('بانتظار تأكيد') || msg.includes('اختيار'), 'رسالة مرحلة الإغلاق تظهر: ' + msg);
  assert.ok(!msg.includes('clb'), 'لا مفاتيح ترجمة خام');
  assert.deepEqual(pageErrors, [], 'لا أخطاء صفحة');
  await p.screenshot({ path: '/downloads/round152-booking-closing-ui.png', fullPage: false });
});
