import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 153 (مراجعة 152 — طلبت تغييرات): حدود إغلاق الخدمة المُثبتة ضد
// السيناريوهات الخصمية التي عرضها المراجع حرفيًا:
// (أ) سعر معروض 200 ثم الكتالوج 999 قبل الموافقة: لا حجز على السعر القديم —
//     إعادة عرض بالشروط الحالية وموافقة جديدة. (ب) مدة 30←15: نفس الشيء (وقت
//     النهاية جزء من الشروط). (ج) تصحيح الهاتف: الأحدث يغلب (01099998888 لا
//     الأقدم). (د) «الرابعة» لا تختار خانة لم تُعرض (المعروض 3 فقط).
// (هـ) قناة حقيقية: لا سجل عرض تركيبي إطلاقًا — الرفض قبل أي قيد.
// (و) رفض صريح بعد عرض معلق: يسقطه — «أكد» لاحقة بلا اختيار جديد لا تحجز.
// (ز) إعادة اختيار خانة بعد عرض معلق: عرض جديد يحل محله والموافقة على الأحدث.
// (ح) فحص الشروط ذريًا لحظة الالتزام (expect) — 409 terms_changed بلا كتابة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

process.env.PG_PORT = '5562';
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
    ? post(`/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`, { customerName: 'عميل', body, eventId: 'r153-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, s.token)
    : post(`/api/channels/${ch.channel.id}/inbound`, { customerName: 'عميل', body, eventId: 'r153-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_7', sender: 'wa_7' }, null, { 'x-channel-key': ch.secret });
  const convId = async () => {
    const convs = (await (await call(`/api/tenants/${s.tenantId}/inbox/conversations`, { headers: { authorization: `Bearer ${s.token}` } })).json()).conversations;
    return (convs.find((cv) => cv.customerName === 'عميل') || convs[0]).id;
  };
  const assist = async () => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${await convId()}/booking-assist`, {}, s.token)).json();
  const state = async () => ({
    bookings: (await pools.adminPool.query('select id, phone, starts_at as sa from bookings where tenant_id = $1 order by created_at', [s.tenantId])).rows,
    pres: (await pools.adminPool.query('select kind, price::float8 p, duration_minutes d, starts_at as sa from booking_presentations where tenant_id = $1 order by created_at', [s.tenantId])).rows,
  });
  return { s, pid, ch, turn, assist, state };
}

test('(أ+ب) تغيّر السعر أو المدة بعد العرض: لا حجز على الشروط القديمة — إعادة عرض وموافقة جديدة', async () => {
  const { s, pid, turn, assist, state } = await scene(`r153a-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  await assist();
  await turn('الخانة الأولى');
  const a1 = await assist();
  assert.equal(a1.closing?.stage, 'awaiting_booking_confirm');
  assert.equal((await state()).pres[0].p, 200, 'العرض على سعر 200');
  // المراجع: السعر 200←999 والمدة 30←15 بين العرض والموافقة
  const changed=await post(`/api/tenants/${s.tenantId}/products/${pid}`,{price:999,durationMinutes:15,expected:{title:'كشف',price:200,durationMinutes:30}},s.token);
  assert.equal(changed.status,200);
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${pid}`,{durationMinutes:60,expected:{title:'كشف',price:999,durationMinutes:30}},s.token)).status,409);
  await turn('تمام، أكد');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'terms_changed_represented', JSON.stringify(a2.closing));
  assert.equal((await state()).bookings.length, 0, 'لا حجز على الشروط القديمة');
  const pres = (await state()).pres;
  assert.equal(pres.length, 2, 'عرض جديد بالشروط الحالية');
  assert.equal(pres[1].p, 999, 'العرض الجديد بالسعر الحالي');
  assert.equal(pres[1].d, 15, 'العرض الجديد بالمدة الحالية');
  // موافقة جديدة على العرض الجديد تحجز بالشروط الحالية
  await turn('موافق');
  const a3 = await assist();
  assert.equal(a3.closing?.stage, 'booking_created', JSON.stringify(a3.closing));
  assert.equal((await state()).bookings.length, 1);
  // نهاية الحجز بالمدة الحالية (15) لا المعروضة قديمًا (30)
  const bk = (await pools.adminPool.query('select starts_at s, ends_at e from bookings where tenant_id = $1', [s.tenantId])).rows[0];
  assert.equal((+new Date(bk.e) - +new Date(bk.s)) / 60000, 15, 'وقت النهاية بالمدة الحالية');
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${pid}`,{durationMinutes:45,expected:{title:'كشف',price:999,durationMinutes:15}},s.token)).status,200);
  const still=(await pools.adminPool.query('select starts_at s,ends_at e from bookings where tenant_id=$1',[s.tenantId])).rows[0];
  assert.deepEqual(still,bk,'editing future service duration does not stretch an existing booking');
});

test('(ج) تصحيح الهاتف: الأحدث في السجل يغلب', async () => {
  const { turn, assist, state } = await scene(`r153b-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01011111111');
  await assist();
  await turn('آسف، الرقم الصح 01099998888');
  await turn('الخانة الأولى');
  await assist();
  await turn('تمام، أكد');
  const a = await assist();
  assert.equal(a.closing?.stage, 'booking_created', JSON.stringify(a.closing));
  assert.equal((await state()).bookings[0].phone, '01099998888', 'التصحيح الأحدث يغلب');
});

test('(د) «الرابعة» لا تختار خانة لم تُعرض — المعروض ثلاث خانات فقط', async () => {
  const { turn, assist, state } = await scene(`r153c-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  const a0 = await assist();
  assert.ok(a0.offer.slots.length >= 4, 'العرض يحمل 4+ خانات والنص يعرض 3');
  await turn('الخانة الرابعة');
  const a1 = await assist();
  assert.notEqual(a1.closing?.stage, 'awaiting_booking_confirm', 'لا عرض لخانة لم تظهر');
  assert.equal((await state()).pres.length, 0, 'لا سجل عرض لخانة غير معروضة');
  assert.equal((await state()).bookings.length, 0);
});

test('(هـ) قناة حقيقية: لا سجل عرض تركيبي قبل البوابة — الرفض أولًا', async () => {
  const { turn, assist, state } = await scene(`r153d-${Math.random()}@x.com`, { simulation: false });
  await turn('عايز أحجز كشف، رقمي 01055556666');
  await assist();
  await turn('الخانة الأولى');
  const a1 = await assist();
  assert.equal(a1.closing?.stage, 'not_simulation_channel', JSON.stringify(a1.closing));
  assert.equal((await state()).pres.length, 0, 'لا سجل تركيبي على قناة حقيقية');
  await turn('تمام، أكد');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'not_simulation_channel');
  assert.equal((await state()).bookings.length, 0);
});

test('(و) رفض صريح بعد عرض معلق يسقطه؛ (ز) إعادة الاختيار تحل محله', async () => {
  const { turn, assist, state } = await scene(`r153e-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  await assist();
  await turn('الخانة الأولى');
  const a1 = await assist();
  const slot1 = a1.closing?.summaryText || '';
  // رفض صريح: العرض المعلق يُسقط
  await turn('لا، بلاش كده');
  const a2 = await assist();
  assert.equal(a2.closing?.stage, 'presentation_declined', JSON.stringify(a2.closing));
  assert.equal((await state()).pres.filter((p) => p.kind === 'declined').length, 1, 'قرار الرفض مسجل');
  // «أكد» لاحقة بلا اختيار جديد: لا حجز على الموافقة المتقادمة
  await turn('تمام، أكد');
  const a3 = await assist();
  assert.notEqual(a3.closing?.stage, 'booking_created', 'لا حجز بعد الرفض');
  assert.equal((await state()).bookings.length, 0, 'الرفض أسقط الموافقة المعلقة');
  // إعادة اختيار: عرض جديد يحل محل المرفوض، والموافقة على الأحدث تحجز الخانة الجديدة
  await turn('الخانة التانية');
  const a4 = await assist();
  assert.equal(a4.closing?.stage, 'awaiting_booking_confirm', JSON.stringify(a4.closing));
  assert.notEqual(a4.closing?.summaryText, slot1, 'العرض الجديد لخانة مختلفة');
  await turn('تمام، أكد');
  const a5 = await assist();
  assert.equal(a5.closing?.stage, 'booking_created', JSON.stringify(a5.closing));
  const bk = (await state()).bookings[0];
  const pres2 = (await state()).pres.filter((p) => p.kind === 'presentation');
  assert.equal(+new Date(bk.sa), +new Date(pres2[pres2.length - 1].sa), 'الحجز على خانة الاختيار الأحدث');
  // وإعادة اختيار أثناء عرض معلق (بلا رفض) تحل محله أيضًا
  const g = await scene(`r153e2-${Math.random()}@x.com`);
  await g.turn('عايز أحجز كشف، رقمي 01055556666');
  await g.assist();
  await g.turn('الخانة الأولى');
  const g1 = await g.assist();
  assert.equal(g1.closing?.stage, 'awaiting_booking_confirm');
  await g.turn('الخانة التالتة');
  const g2 = await g.assist();
  assert.equal(g2.closing?.stage, 'awaiting_booking_confirm', 'إعادة الاختيار تسجل عرضًا جديدًا');
  assert.equal((await g.state()).pres.filter((p) => p.kind === 'presentation').length, 2, 'عرضان: الأولى ثم التالتة');
  await g.turn('تمام، أكد');
  const g3 = await g.assist();
  assert.equal(g3.closing?.stage, 'booking_created', JSON.stringify(g3.closing));
  const gbk = (await g.state()).bookings[0];
  const gpres = (await g.state()).pres.filter((p) => p.kind === 'presentation');
  assert.equal(+new Date(gbk.sa), +new Date(gpres[1].sa), 'الحجز على «التالتة» لا «الأولى»');
});

test('(ح) فحص الشروط ذريًا لحظة الالتزام: expect لا يطابق الحي = 409 بلا كتابة', async () => {
  const { s, pid, ch, turn, assist, state } = await scene(`r153f-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  const a0 = await assist();
  const offerId = a0.offer.id;
  const slot = a0.offer.slots[0];
  const convId = (await pools.adminPool.query('select id from conversations where tenant_id = $1', [s.tenantId])).rows[0].id;
  // expect بشروط لا تطابق الحالية: يرفض ذريًا تحت نفس قفل السعة
  const bad = await repo.channelInboundInternal(s.tenantId, ch.channel.id, {
    type: 'booking', offerId, startsAt: slot.startsAt, customerName: 'عميل', phone: '01055556666',
    conversationId: convId, sender: 'wa_7', eventId: 'r153-expect-1',
    expect: { price: 123, durationMinutes: 99 },
  });
  assert.equal(bad.error, 409, JSON.stringify(bad));
  assert.equal(bad.code, 'terms_changed');
  assert.equal((await state()).bookings.length, 0, 'لا كتابة عند عدم التطابق');
  // expect مطابق للحالي: ينشئ
  const ok = await repo.channelInboundInternal(s.tenantId, ch.channel.id, {
    type: 'booking', offerId, startsAt: slot.startsAt, customerName: 'عميل', phone: '01055556666',
    conversationId: convId, sender: 'wa_7', eventId: 'r153-expect-2',
    expect: { price: 200, durationMinutes: 30 },
  });
  assert.ok(ok.booking, JSON.stringify(ok));
  assert.equal((await state()).bookings.length, 1);
});

test('واجهة المراحل المُصلحة: إعادة العرض بعد تغيّر الشروط + الرفض تظهران موسومتين', async () => {
  const { s, pid, turn, assist } = await scene(`r153g-${Math.random()}@x.com`);
  await turn('عايز أحجز كشف، رقمي 01055556666');
  await assist();
  await turn('الخانة الأولى');
  await assist();
  await pools.adminPool.query('update products set price = 999 where tenant_id = $1 and id = $2', [s.tenantId, pid]);
  await turn('تمام، أكد');
  await assist(); // terms_changed_represented
  await turn('لا، بلاش');
  await assist(); // presentation_declined
  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 1000 });
  await p.goto(base + '/', { waitUntil: 'networkidle0' });
  await p.evaluate((t1, t2) => { sessionStorage.setItem('wk_token', t1); sessionStorage.setItem('wk_tenant', t2); sessionStorage.setItem('wk_email', 'r153g@x.test'); }, s.token, s.tenantId);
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
  const msg = await p.evaluate(() => document.querySelector('#inMsg')?.textContent ?? '');
  assert.ok(msg.includes('رفض') || msg.includes('ألغى'), 'رسالة مرحلة الرفض: ' + msg);
  assert.ok(!msg.includes('clb'), 'لا مفاتيح خام');
  await p.screenshot({ path: '/downloads/round153-fixed-stages.png', fullPage: false });
  await p.close();
});
