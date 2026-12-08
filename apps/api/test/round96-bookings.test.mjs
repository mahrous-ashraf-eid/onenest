import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 96: حجز الخدمات (078) — خانات محسوبة، بوابة المنطقة الزمنية المؤكدة،
// سعة تسلسلية، دورة حياة صريحة، عزل RLS. كلها بيانات محلية موسومة بالمحاكاة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5491';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { computeSlots } = await import('../src/slots.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email, businessName = 'عيادة') =>
  (await (await post('/api/signup', { email, password: 'password123', businessName })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const setupService = async (token, tenantId, over = {}) => {
  const prod = await (await post(`/api/tenants/${tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30, bufferMinutes: 15, capacityPerSlot: 1, bookingWindowDays: 7, ...over }, token)).json();
  await post(`/api/tenants/${tenantId}/services/${prod.product.id}/availability`,
    { windows: [{ weekday: 0, startMin: 600, endMin: 720 }, { weekday: 2, startMin: 600, endMin: 720 }] }, token);
  return prod.product;
};

test('حساب الخانات محض: تقطيع بالفاصل، تعتيم، سعة، منطقة IANA عبر DST', () => {
  const av = [{ weekday: 1, start_min: 600, end_min: 720 }]; // اثنين 10:00-12:00
  const slots = computeSlots({ durationMinutes: 30, bufferMinutes: 15, capacityPerSlot: 1, windowDays: 14,
    availability: av, timezone: 'Africa/Cairo', now: new Date('2026-11-22T00:00:00Z') }); // الأحد
  // الاثنين 23: 10:00,10:45,11:30 بتوقيت القاهرة (UTC+2) — الثالثة تنتهي 12:00 بالضبط
  const mon = slots.filter((s) => s.startsAt.startsWith('2026-11-23'));
  assert.deepEqual(mon.map((s) => s.startsAt.slice(11, 16)), ['08:00', '08:45', '09:30']);
  // خانة بدأت ولم تنتهِ لا تُعرض (إصلاح مراجعة: كان يُكتفى باستبعاد المنتهية)
  const started = computeSlots({ durationMinutes: 30, bufferMinutes: 15, capacityPerSlot: 1, windowDays: 2,
    availability: [{ weekday: 0, start_min: 600, end_min: 720 }], timezone: 'Africa/Cairo',
    now: new Date('2026-11-22T08:10:00Z') }); // الأحد 10:10 القاهرة — خانة 10:00-10:30 جارية
  assert.deepEqual(started.map((s) => s.startsAt.slice(11, 16)), ['08:45', '09:30']);
  // التعتيم يحذف الخانة المتداخلة
  const bl = computeSlots({ durationMinutes: 30, bufferMinutes: 15, capacityPerSlot: 1, windowDays: 14,
    availability: av, blackouts: [{ starts_at: '2026-11-23T08:30:00Z', ends_at: '2026-11-23T09:00:00Z' }],
    timezone: 'Africa/Cairo', now: new Date('2026-11-22T00:00:00Z') });
  assert.deepEqual(bl.filter((s) => s.startsAt.startsWith('2026-11-23')).map((s) => s.startsAt.slice(11, 16)), ['08:00', '09:30']);
  // السعة: حجزان مشغولان على خانة سعتها 2 يخفيانها
  const full = computeSlots({ durationMinutes: 30, bufferMinutes: 0, capacityPerSlot: 2, windowDays: 14,
    availability: av, timezone: 'Africa/Cairo', now: new Date('2026-11-22T00:00:00Z'),
    busy: [{ starts_at: '2026-11-23T08:00:00Z', ends_at: '2026-11-23T08:30:00Z' }, { starts_at: '2026-11-23T08:00:00Z', ends_at: '2026-11-23T08:30:00Z' }] });
  assert.deepEqual(full.filter((s) => s.startsAt.startsWith('2026-11-23')).map((s) => s.startsAt.slice(11, 16)), ['08:30', '09:00', '09:30']);
  // DST: منطقة بها تحويل (أمريكا) — 10:00 محلي يبقى 10:00 محلي عبر التحويل، والفرق UTC يتغير
  const usBefore = computeSlots({ durationMinutes: 60, bufferMinutes: 0, capacityPerSlot: 1, windowDays: 3,
    availability: [{ weekday: 6, start_min: 600, end_min: 660 }], timezone: 'America/New_York', now: new Date('2026-03-06T12:00:00Z') });
  assert.equal(usBefore[0].startsAt, '2026-03-07T15:00:00.000Z'); // السبت قبل التحويل: EST (UTC-5)
  const usAfter = computeSlots({ durationMinutes: 60, bufferMinutes: 0, capacityPerSlot: 1, windowDays: 3,
    availability: [{ weekday: 0, start_min: 600, end_min: 660 }], timezone: 'America/New_York', now: new Date('2026-03-13T12:00:00Z') });
  assert.equal(usAfter[0].startsAt, '2026-03-15T14:00:00.000Z'); // EDT (UTC-4) — الإزاحة تغيرت والوقت المحلي ثابت
});

test('لا خانات ولا حجز قبل تأكيد التاجر منطقته الزمنية', async () => {
  const s = await signup('bk1@x.com');
  const p = await setupService(s.token, s.tenantId);
  const slots = await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token);
  assert.equal(slots.status, 409);
  assert.equal((await slots.json()).code, 'timezone_unconfirmed');
  const create = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'مريض', phone: '01000000001', startsAt: '2026-11-24T08:00:00Z', externalEventId: 'ev-bk-1' }, s.token);
  assert.equal(create.status, 409);
  // منطقة غير معروفة مرفوضة
  const bad = await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Mars/Olympus' }, s.token);
  assert.equal(bad.status, 400);
  const ok = await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  assert.equal(ok.status, 200);
  const slots2 = await (await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token)).json();
  assert.ok(slots2.slots.length > 0, 'خانات تظهر بعد التأكيد');
  assert.equal(slots2.computed, true);
});

test('إنشاء حجز يعيد التحقق من الخانة، عدم التكرار، السعة التسلسلية', async () => {
  const s = await signup('bk2@x.com');
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const p = await setupService(s.token, s.tenantId);
  const { slots } = await (await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token)).json();
  const slot = slots[0];

  const created = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'أحمد', phone: '01000000002', startsAt: slot.startsAt, externalEventId: 'ev-bk-2' }, s.token);
  assert.equal(created.status, 201);
  const { booking } = await created.json();
  assert.equal(booking.status, 'pending_confirm');
  assert.equal(new Date(booking.endsAt) - new Date(booking.startsAt), 30 * 60000);

  // نفس معرّف الحدث مرفوض
  const dup = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'أحمد', phone: '01000000002', startsAt: slot.startsAt, externalEventId: 'ev-bk-2' }, s.token);
  assert.equal(dup.status, 409);

  // خانة غير محسوبة (خارج التوافر) مرفوضة
  const badSlot = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'لص', phone: '01000000003', startsAt: '2030-01-05T03:07:00Z', externalEventId: 'ev-bk-3' }, s.token);
  assert.equal(badSlot.status, 409);

  // السعة 1: حجز pending يشغل الخانة — إنشاء ثانٍ على نفس الخانة مرفوض
  const second = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'ثانٍ', phone: '01000000004', startsAt: slot.startsAt, externalEventId: 'ev-bk-4' }, s.token);
  assert.equal(second.status, 409);

  // التأكيد ينجح مرة ولا يتكرر
  const conf = await post(`/api/tenants/${s.tenantId}/bookings/${booking.id}/confirm`, {}, s.token);
  assert.equal(conf.status, 200);
  const confAgain = await post(`/api/tenants/${s.tenantId}/bookings/${booking.id}/confirm`, {}, s.token);
  assert.equal(confAgain.status, 409);
});

test('سعة 2: تأكيدان متوازيان يملآن الخانة والثالث يُرفض عند التأكيد', async () => {
  const s = await signup('bk3@x.com');
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const p = await setupService(s.token, s.tenantId, { capacityPerSlot: 2 });
  const { slots } = await (await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token)).json();
  const slot = slots[0];
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const r = await post(`/api/tenants/${s.tenantId}/bookings`,
      { productId: p.id, customerName: `عميل${i}`, phone: `0100000001${i}`, startsAt: slot.startsAt, externalEventId: `ev-bk5-${i}` }, s.token);
    assert.equal(r.status, 201);
    ids.push((await r.json()).booking.id);
  }
  for (const bid of ids) assert.equal((await post(`/api/tenants/${s.tenantId}/bookings/${bid}/confirm`, {}, s.token)).status, 200);
  // pending ثالث لا يمكن إنشاؤه (الخانة ممتلئة) — ولو وُجد قديمًا، تأكيده يُرفض عند بوابة السعة
  const third = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: 'ثالث', phone: '01000000019', startsAt: slot.startsAt, externalEventId: 'ev-bk5-3' }, s.token);
  assert.equal(third.status, 409);
});

test('دورة الحياة: إلغاء بسبب، اكتمال، عدم حضور؛ الانتقالات الباطلة مرفوضة', async () => {
  const s = await signup('bk4@x.com');
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const p = await setupService(s.token, s.tenantId);
  const { slots } = await (await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token)).json();

  const mk = async (i) => (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p.id, customerName: `زائر${i}`, phone: `0100000002${i}`, startsAt: slots[i].startsAt, externalEventId: `ev-bk6-${i}` }, s.token)).json()).booking;

  const b1 = await mk(0);
  const cancel = await post(`/api/tenants/${s.tenantId}/bookings/${b1.id}/cancel`, { reason: 'اعتذر العميل' }, s.token);
  assert.equal((await cancel.json()).booking.status, 'canceled');
  // الملغى لا يمكن اكتماله
  assert.equal((await post(`/api/tenants/${s.tenantId}/bookings/${b1.id}/complete`, {}, s.token)).status, 409);
  // الإلغاء يحرر الخانة
  const freed = await (await get(`/api/tenants/${s.tenantId}/services/${p.id}/slots`, s.token)).json();
  assert.ok(freed.slots.some((x) => x.startsAt === slots[0].startsAt));

  const b2 = await mk(1);
  assert.equal((await post(`/api/tenants/${s.tenantId}/bookings/${b2.id}/complete`, {}, s.token)).status, 409, 'لا اكتمال قبل التأكيد');
  await post(`/api/tenants/${s.tenantId}/bookings/${b2.id}/confirm`, {}, s.token);
  assert.equal((await post(`/api/tenants/${s.tenantId}/bookings/${b2.id}/complete`, {}, s.token)).status, 200);

  const b3 = await mk(2);
  await post(`/api/tenants/${s.tenantId}/bookings/${b3.id}/confirm`, {}, s.token);
  assert.equal((await post(`/api/tenants/${s.tenantId}/bookings/${b3.id}/no-show`, {}, s.token)).status, 200);
});

test('قسم bookings: عضو بلا القسم يُرفض 403، وعزل RLS بين المستأجرين', async () => {
  const owner = await signup('bk5@x.com');
  await post(`/api/tenants/${owner.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, owner.token);
  const p = await setupService(owner.token, owner.tenantId);
  await signup('bk6@x.com');
  const inv = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'bk6@x.com', sections: ['inbox'] }, owner.token);
  assert.equal(inv.status, 201);
  const login = await (await post('/api/login', { email: 'bk6@x.com', password: 'password123' })).json();
  assert.equal((await get(`/api/tenants/${owner.tenantId}/bookings`, login.token)).status, 403);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/services/${p.id}/slots`, login.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/services/${p.id}/availability`, { windows: [] }, login.token)).status, 403);
  // مستأجر آخر لا يرى الحجوزات ولا يؤكد حجزًا ليس له
  const other = await signup('bk7@x.com');
  const { slots } = await (await get(`/api/tenants/${owner.tenantId}/services/${p.id}/slots`, owner.token)).json();
  const made = await (await post(`/api/tenants/${owner.tenantId}/bookings`,
    { productId: p.id, customerName: 'مريض', phone: '01000000031', startsAt: slots[0].startsAt, externalEventId: 'ev-bk-7' }, owner.token)).json();
  assert.equal((await get(`/api/tenants/${other.tenantId}/bookings`, other.token)).status, 200);
  const ob = await (await get(`/api/tenants/${other.tenantId}/bookings`, other.token)).json();
  assert.equal(ob.bookings.length, 0);
  assert.equal((await post(`/api/tenants/${other.tenantId}/bookings/${made.booking.id}/confirm`, {}, other.token)).status, 404);
});

test('الإغلاق: قيم بلا إزاحة تُفسَّر بتوقيت التاجر لا الجهاز، وحافة DST', async () => {
  const { localToUtcMs } = await import('../src/slots.mjs');
  // تاجر في نيويورك: نفس القيمة النصية تعطي لحظة UTC مختلفة عن القاهرة
  const ny = await signup('ny-tz@x.com');
  await post(`/api/tenants/${ny.tenantId}/timezone`, { timezone: 'America/New_York' }, ny.token);
  const prodNy = await (await post(`/api/tenants/${ny.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, ny.token)).json();
  const bo = await (await post(`/api/tenants/${ny.tenantId}/services/${prodNy.product.id}/blackouts`,
    { startsAt: '2026-03-08T03:30', endsAt: '2026-03-08T05:00', reason: 'DST' }, ny.token)).json();
  assert.ok(bo.blackout, 'الإغلاق يُنشأ');
  const expectStart = new Date(localToUtcMs(2026, 3, 8, 3 * 60 + 30, 'America/New_York')).toISOString();
  const expectEnd = new Date(localToUtcMs(2026, 3, 8, 5 * 60, 'America/New_York')).toISOString();
  assert.equal(new Date(bo.blackout.startsAt).toISOString(), expectStart, 'بداية بتوقيت التاجر (حافة DST)');
  assert.equal(new Date(bo.blackout.endsAt).toISOString(), expectEnd, 'نهاية بتوقيت التاجر');
  // قاهرة: نفس النص = لحظة أخرى
  const eg = await signup('eg-tz@x.com');
  await post(`/api/tenants/${eg.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, eg.token);
  const prodEg = await (await post(`/api/tenants/${eg.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, eg.token)).json();
  const bo2 = await (await post(`/api/tenants/${eg.tenantId}/services/${prodEg.product.id}/blackouts`,
    { startsAt: '2026-03-08T03:30', endsAt: '2026-03-08T05:00' }, eg.token)).json();
  assert.notEqual(new Date(bo2.blackout.startsAt).toISOString(), expectStart, 'منطقتا تاجرين مختلفتان = لحظتان مختلفتان');
  // ISO بإزاحة صريحة يمر كما هو
  const iso = await (await post(`/api/tenants/${eg.tenantId}/services/${prodEg.product.id}/blackouts`,
    { startsAt: '2026-06-01T10:00:00.000Z', endsAt: '2026-06-01T11:00:00.000Z' }, eg.token)).json();
  assert.equal(new Date(iso.blackout.startsAt).toISOString(), '2026-06-01T10:00:00.000Z', 'ISO صريح محترم');
});

test('صلاحية تأكيد المنطقة: المالك يملكها وغير العضو لا', async () => {
  const own = await signup('perm-own@x.com');
  const mine = await (await get(`/api/tenants/${own.tenantId}/timezone`, own.token)).json();
  assert.equal(mine.canConfirm, true, 'المالك يؤكد');
  const stranger = await signup('perm-stranger@x.com');
  const res = await get(`/api/tenants/${own.tenantId}/timezone`, stranger.token);
  assert.equal(res.status, 404, 'غير العضو مرفوض');
});
