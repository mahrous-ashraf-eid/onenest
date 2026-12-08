import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 115: دخل الحجز المحادثي — مساعد الحجز (عرض خانات حتمي mock موسوم) ثم حدث
// حجز القناة بمرجع العرض: نسب فقط، بوابات الإنشاء كاملة تعاد، idempotent بالحدث.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5516';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, n = 0;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function scene({ confirmTz = true } = {}) {
  const s = await repo.signup({ email: `bkconv${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  if (confirmTz) await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  const windows = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 }));
  const av = await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows });
  assert.equal(av.error, undefined, JSON.stringify(av));
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز أحجز كشف', eventId: 'synthetic-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.bookingAssist(user, s.tenantId, inbound.conversationId);
  return { s, user, prod, ch, ctx, inbound, assist };
}

test('مساعد الحجز: رد mock موسوم + عرض خانات حتمي، وتكرار نفس الرسالة يعيد العرض', async () => {
  const { assist } = await scene();
  assert.ok(assist.suggestion, 'رد مقترح موجود');
  assert.ok(assist.offer, JSON.stringify(assist));
  assert.equal(assist.offer.mock, true, 'موسوم mock');
  assert.equal(assist.offer.status, 'open');
  assert.ok(assist.offer.slots.length >= 1 && assist.offer.slots.length <= 5, 'حتى 5 خانات');
  assert.deepEqual(assist.offer.missingFields, ['phone']);
  // مراجعة 116: الاقتراح لا يناقض العرض أبدًا — قالب البضائع العام كان يدّعي «غير متوفر»
  // لأن مخزون الخدمة صفر؛ قالب الحجز الحتمي يشتق من الخانات المحسوبة نفسها
  assert.ok(!assist.suggestion.text.includes('غير متوفر'), 'لا تناقض مع العرض');
  assert.ok(assist.suggestion.text.includes('كشف'), 'الاقتراح يذكر الخدمة');
  assert.equal(assist.suggestion.mock, true, 'موسوم mock');
});

test('خدمة متاحة بمخزون صفر: العرض والاقتراح سليمان (الخدمات لا تستخدم المخزون)', async () => {
  const { user, prod, assist, s } = await scene();
  const row = (await pools.adminPool.query('select stock::int st, kind from products where tenant_id=$1 and id=$2', [s.tenantId, prod.product.id])).rows[0];
  assert.equal(row.st, 0, 'مخزون الخدمة صفر');
  assert.equal(row.kind, 'service');
  assert.ok(assist.offer && assist.offer.slots.length >= 1, 'العرض قائم رغم المخزون الصفري');
  assert.ok(!assist.suggestion.text.includes('غير متوفر'), 'لا ادعاء عدم توفر');
});

test('خدمة مطابقة بلا خانات متاحة: بلا عرض واقتراح امتلاء صادق', async () => {
  const s = await repo.signup({ email: `bkfull${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30, bookingWindowDays: 7 });
  const av = await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows: [{ weekday: 0, startMin: 540, endMin: 1020 }] });
  assert.equal(av.error, undefined, JSON.stringify(av));
  const now = new Date();
  const bo = await repo.addServiceBlackout(user, s.tenantId, prod.product.id, { startsAt: now.toISOString(), endsAt: new Date(+now + 31 * 86400000).toISOString(), reason: 'test' });
  assert.equal(bo.error, undefined, JSON.stringify(bo));
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز أحجز كشف', eventId: 'synthetic-full-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.bookingAssist(user, s.tenantId, inbound.conversationId);
  assert.equal(assist.offer, null, 'لا عرض بلا خانات');
  assert.ok(assist.suggestion.text.includes('مكتمل الحجوزات'), JSON.stringify(assist.suggestion));
  assert.ok(!assist.suggestion.text.includes('غير متوفر'), 'صياغة صادقة: امتلاء خانات لا عدم توفر خدمة');
});

test('مسربان بنفس اللحظات: الاقتراح يعرض لحظات فريدة، والتحويل بمورد صريح محفوظ', async () => {
  const s = await repo.signup({ email: `bklane${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) });
  const r1 = await repo.addResource(user, s.tenantId, prod.product.id, { name: 'د. أحمد' });
  const r2 = await repo.addResource(user, s.tenantId, prod.product.id, { name: 'د. سارة' });
  assert.ok(r1.resource && r2.resource, JSON.stringify({ r1, r2 }));
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز أحجز كشف', eventId: 'synthetic-lane-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.bookingAssist(user, s.tenantId, inbound.conversationId);
  assert.ok(assist.offer, JSON.stringify(assist));
  const instants = assist.offer.slots.map((sl) => sl.startsAt);
  assert.ok(new Set(instants).size < instants.length, 'اللقطة المخزنة لكل مسرب — لحظات مكررة متوقعة');
  // النص: كل لحظة معروضة مرة واحدة على الأكثر
  const times = assist.suggestion.text.match(/[0-9٠-٩]{1,2}:[0-9٠-٩]{2}/g) || []; // أرقام عربية-هندية في ar-EG
  assert.equal(new Set(times).size, times.length, 'لا تكرار لحظة في النص: ' + assist.suggestion.text);
  assert.ok(times.length >= 1 && times.length <= 3, 'حتى ثلاث لحظات');
  // التحويل بمورد صريح يحفظ ربط المسرب
  const slot = assist.offer.slots.find((sl) => sl.resourceId === r2.resource.id);
  assert.ok(slot, 'لحظة معروضة على مسرب د. سارة');
  const out = await repo.channelInbound(ch.channel.id, { type: 'booking', offerId: assist.offer.id, startsAt: slot.startsAt,
    customerName: 'عميل محاكاة', phone: '01012345678', resourceId: r2.resource.id, eventId: 'bk-lane-' + n, conversationId: inbound.conversationId, sender: '201012345678' }, ctx);
  assert.ok(out.booking, JSON.stringify(out));
  assert.equal(out.booking.resourceId, r2.resource.id, 'ربط المورد محفوظ في التحويل');
});

test('إعادة مساعد الحجز على نفس الرسالة: العرض نفسه واقتراح متسق غير مناقض', async () => {
  const { user, inbound, s, assist } = await scene();
  assert.ok(assist.offer, JSON.stringify(assist));
  const again = await repo.bookingAssist(user, s.tenantId, inbound.conversationId);
  assert.equal(again.offer && again.offer.id, assist.offer.id, 'نفس العرض');
  assert.equal(again.offer.duplicate, true);
  assert.ok(!again.suggestion.text.includes('غير متوفر'), 'إعادة العرض أيضًا بلا تناقض');
  assert.ok(again.suggestion.text.includes('كشف'));
});

test('حدث حجز بمرجع العرض: ينشئ pending_confirm بنسب كامل ويظهر في قائمة العروض', async () => {
  const { user, ch, ctx, inbound, assist, s } = await scene();
  const slot = assist.offer.slots[0];
  const out = await repo.channelInbound(ch.channel.id, {
    type: 'booking', offerId: assist.offer.id, startsAt: slot.startsAt, customerName: 'عميل محاكاة',
    phone: '01012345678', eventId: 'bk-ev-' + n, conversationId: inbound.conversationId, sender: '201012345678' }, ctx);
  assert.ok(out.booking, JSON.stringify(out));
  assert.equal(out.booking.status, 'pending_confirm');
  assert.equal(out.booking.sourceOfferId, assist.offer.id, 'نسب العرض');
  assert.equal(out.booking.sourceConversationId, inbound.conversationId);
  assert.equal(out.booking.shopperHandle, '201012345678');
  const list = await repo.listBookingOffers(user, s.tenantId, inbound.conversationId);
  const o = list.offers.find((x) => x.id === assist.offer.id);
  assert.equal(o.booking && o.booking.id, out.booking.id, 'النسب العكسي ظاهر');
});

test('إعادة تسليم حدث الحجز نفسه: duplicate بلا حجز ثانٍ', async () => {
  const { ch, ctx, inbound, assist, s } = await scene();
  const ev = { type: 'booking', offerId: assist.offer.id, startsAt: assist.offer.slots[0].startsAt, customerName: 'عميل محاكاة', phone: '01012345678', eventId: 'bk-ev-' + n, conversationId: inbound.conversationId, sender: '201012345678' };
  const first = await repo.channelInbound(ch.channel.id, ev, ctx);
  assert.ok(first.booking, JSON.stringify(first));
  const again = await repo.channelInbound(ch.channel.id, ev, ctx);
  assert.equal(again.duplicate, true, JSON.stringify(again));
  const cnt = (await pools.adminPool.query('select count(*)::int c from bookings where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(cnt, 1);
});

test('خانة من خارج المعروض أو عرض محادثة أخرى: 409 بلا حجز', async () => {
  const { ch, ctx, inbound, assist, s } = await scene();
  const baseEv = { type: 'booking', offerId: assist.offer.id, customerName: 'عميل محاكاة', phone: '01012345678', conversationId: inbound.conversationId, sender: '201012345678' };
  const wrongSlot = new Date(+new Date(assist.offer.slots[0].startsAt) + 7 * 60000).toISOString();
  const bad1 = await repo.channelInbound(ch.channel.id, { ...baseEv, startsAt: wrongSlot, eventId: 'bk-bad1-' + n }, ctx);
  assert.equal(bad1.error, 409, JSON.stringify(bad1));
  const other = await scene();
  const bad2 = await repo.channelInbound(other.ch.channel.id, { ...baseEv, offerId: assist.offer.id, startsAt: assist.offer.slots[0].startsAt, eventId: 'bk-bad2-' + n, conversationId: other.inbound.conversationId }, other.ctx);
  assert.equal(bad2.error, 409, JSON.stringify(bad2));
  const cnt = (await pools.adminPool.query('select count(*)::int c from bookings where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(cnt, 0, 'لا حجز بعد الرفض');
});

test('سعة ممتلئة عند التحويل: 409 الخانة لم تعد متاحة', async () => {
  const { user, ch, ctx, inbound, assist, prod, s } = await scene();
  const slot = assist.offer.slots[0];
  const manual = await repo.createBooking(user, s.tenantId, { productId: prod.product.id, customerName: 'يدوي', phone: '01099999999', startsAt: slot.startsAt, externalEventId: 'manual-' + n });
  assert.ok(manual.booking, JSON.stringify(manual));
  const out = await repo.channelInbound(ch.channel.id, { type: 'booking', offerId: assist.offer.id, startsAt: slot.startsAt, customerName: 'عميل محاكاة', phone: '01012345678', eventId: 'bk-ev-' + n, conversationId: inbound.conversationId, sender: '201012345678' }, ctx);
  assert.equal(out.error, 409, JSON.stringify(out));
  const cnt = (await pools.adminPool.query('select count(*)::int c from bookings where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(cnt, 1, 'الحجز اليدوي فقط');
});

test('بلا تأكيد منطقة زمنية: اقتراح بلا عرض؛ وHTTP: 401 بلا جلسة و200 للمالك', async () => {
  const { assist, s, inbound } = await scene({ confirmTz: false });
  assert.ok(assist.suggestion);
  assert.equal(assist.offer, null, 'لا عرض بمنطقة مفترضة');
  assert.ok(assist.suggestion.text.includes('هنأكد المواعيد'), 'لا ادعاءات وقت قبل تأكيد المنطقة');
  assert.ok(!assist.suggestion.text.includes('متاح —'), 'لا خانات معروضة في النص');
  const noAuth = await post(`/api/tenants/${s.tenantId}/inbox/conversations/${inbound.conversationId}/booking-assist`, {});
  assert.equal(noAuth.status, 401);
  const ok = await post(`/api/tenants/${s.tenantId}/inbox/conversations/${inbound.conversationId}/booking-offers`, {}, s.token);
  assert.equal(ok.status, 404, 'booking-offers GET فقط — غيرها يسقط 404 كنمط sales-quotes');
  const okGet = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${inbound.conversationId}/booking-offers`, { headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(okGet.status, 200);
});
