import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 122: تسوية التقويم الخارجي (P2) — مستورد ICS محلي موسوم: الأحداث تحجب
// الخانات الجديدة، التداخل مع حجز قائم ينشئ بند تسوية مرئيًا (لا إلغاء آلي)،
// إعادة الاستيراد idempotent، والحسم dismiss/cancel/rebook ببوابات التوفر كاملة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5518';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;

before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => { await pools.stop(); });

const ics = (events) => 'BEGIN:VCALENDAR\n' + events.map((e) =>
  `BEGIN:VEVENT\nUID:${e.uid}\nDTSTART:${e.dtstart}\nDTEND:${e.dtend}\nSUMMARY:${e.summary || ''}\nEND:VEVENT`).join('\n') + '\nEND:VCALENDAR';
const z = (iso) => iso.replace(/[-:]/g, '').replace('.000', '');

async function scene({ withResources = false } = {}) {
  const s = await repo.signup({ email: `ecal${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  const av = await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) });
  assert.equal(av.error, undefined, JSON.stringify(av));
  let r1 = null, r2 = null;
  if (withResources) {
    r1 = (await repo.addResource(user, s.tenantId, prod.product.id, { name: 'طبيب أ' })).resource;
    r2 = (await repo.addResource(user, s.tenantId, prod.product.id, { name: 'طبيب ب' })).resource;
  }
  return { s, user, prod, r1, r2 };
}

async function firstSlot(sc, resourceId) {
  const slots = await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id);
  assert.equal(slots.error, undefined, JSON.stringify(slots));
  assert.ok(slots.slots.length > 0, 'خانات متاحة');
  return slots.slots[0].startsAt;
}

async function confirmedBooking(sc, startsAt, resourceId) {
  const b = await repo.createBooking(sc.user, sc.s.tenantId, { productId: sc.prod.product.id, customerName: 'مريض', phone: '01012345678', startsAt, externalEventId: 'manual-' + (++n), resourceId });
  assert.equal(b.error, undefined, JSON.stringify(b));
  const cf = await repo.transitionBooking(sc.user, sc.s.tenantId, b.booking.id, 'confirm');
  assert.equal(cf.error, undefined, JSON.stringify(cf));
  return b.booking.id;
}

test('استيراد أساسي بلغة اللقطة: الأحداث تُسجل مرة وإعادة الاستيراد unchanged بلا أثر', async () => {
  const sc = await scene();
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, { label: 'تقويم العيادة' });
  assert.equal(src.error, undefined, JSON.stringify(src));
  assert.equal(src.source.kind, 'ics-fixture');
  const doc = ics([{ uid: 'e1', dtstart: '20261130T100000Z', dtend: '20261130T103000Z' }, { uid: 'e2', dtstart: '20261130T110000Z', dtend: '20261130T113000Z' }]);
  const r1 = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: doc });
  assert.deepEqual([r1.imported, r1.unchanged, r1.conflictsOpened], [2, 0, 0], JSON.stringify(r1));
  const r2 = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: doc });
  assert.deepEqual([r2.imported, r2.unchanged, r2.conflictsOpened, r2.conflictsClosed, r2.removed], [0, 2, 0, 0, 0], 'إعادة الاستيراد بلا أثر');
});

test('الحدث المستورد يحجب الخانات الجديدة على نفس اللحظة', async () => {
  const sc = await scene();
  const slot = await firstSlot(sc);
  const before = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots.map((x) => x.startsAt);
  assert.ok(before.includes(slot));
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const start = new Date(slot), end = new Date(+start + 30 * 60000);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'block1', dtstart: z(start.toISOString()), dtend: z(end.toISOString()) }]) });
  const after = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots.map((x) => x.startsAt);
  assert.ok(!after.includes(slot), 'الخانة المحجوبة خارجيًا لم تعد معروضة');
  assert.ok(after.length < before.length);
});

test('تداخل مع حجز مؤكد: بند تسوية مفتوح والحجز يبقى مؤكدًا — لا إلغاء آلي', async () => {
  const sc = await scene();
  const slot = await firstSlot(sc);
  const bookingId = await confirmedBooking(sc, slot);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, { label: 'خارجي' });
  const start = new Date(slot);
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'conf1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()), summary: 'اجتماع خارجي' }]) });
  assert.equal(r.conflictsOpened, 1, JSON.stringify(r));
  const items = await repo.listReconciliationItems(sc.user, sc.s.tenantId, {});
  assert.equal(items.items.length, 1);
  assert.equal(items.items[0].bookingId, bookingId);
  assert.equal(items.items[0].bookingStatus, 'confirmed', 'الحجز لم يُمسّ');
  assert.equal(items.items[0].busySummary, 'اجتماع خارجي');
  const bk = (await pools.adminPool.query('select status from bookings where id=$1', [bookingId])).rows[0];
  assert.equal(bk.status, 'confirmed');
  // إعادة الاستيراد لا تكرر البند
  const r2 = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'conf1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  assert.equal(r2.conflictsOpened, 0);
  const cnt = (await pools.adminPool.query('select count(*)::int c from booking_reconciliation where tenant_id=$1', [sc.s.tenantId])).rows[0].c;
  assert.equal(cnt, 1);
});

test('الحسم بالإغلاق بملاحظة: dismiss يسجل الملاحظة ولا يمس الحجز', async () => {
  const sc = await scene();
  const slot = await firstSlot(sc);
  const bookingId = await confirmedBooking(sc, slot);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const start = new Date(slot);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'd1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  const item = (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items[0];
  const r = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'العميل أكد هاتفيًا' });
  assert.equal(r.item.status, 'dismissed');
  const again = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', {});
  assert.equal(again.error, 409, 'البند المحسوم لا يُعاد');
  const bk = (await pools.adminPool.query('select status from bookings where id=$1', [bookingId])).rows[0];
  assert.equal(bk.status, 'confirmed');
});

test('الحسم بالإلغاء: الحجز يُلغى بسبب موثق', async () => {
  const sc = await scene();
  const slot = await firstSlot(sc);
  const bookingId = await confirmedBooking(sc, slot);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const start = new Date(slot);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'c1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  const item = (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items[0];
  const r = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'cancel', { note: 'ازدواج مع العيادة الخارجية' });
  assert.equal(r.item.status, 'canceled');
  const bk = (await pools.adminPool.query('select status, cancel_reason from bookings where id=$1', [bookingId])).rows[0];
  assert.equal(bk.status, 'canceled');
  assert.equal(bk.cancel_reason, 'ازدواج مع العيادة الخارجية');
});

test('الحسم بإعادة الجدولة: ينقل لخانة متاحة، والخانة المحتلة تُرفض 409', async () => {
  const sc = await scene();
  const slots1 = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots;
  const slot = slots1[0].startsAt;
  const bookingId = await confirmedBooking(sc, slot);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const start = new Date(slot);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'r1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  const item = (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items[0];
  // خانة مشغولة (الأصلية المحجوبة خارجيًا) تُرفض
  const bad = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'rebook', { startsAt: slot });
  assert.equal(bad.error, 409, JSON.stringify(bad));
  // خانة متاحة لاحقة تُقبل
  const slots2 = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots;
  const target = slots2.find((x) => x.startsAt !== slot);
  assert.ok(target, 'خانة بديلة موجودة');
  const ok = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'rebook', { startsAt: target.startsAt, note: 'نقل بطلب العميل' });
  assert.equal(ok.error, undefined, JSON.stringify(ok));
  assert.equal(ok.item.status, 'rebooked');
  const bk = (await pools.adminPool.query('select starts_at, status from bookings where id=$1', [bookingId])).rows[0];
  assert.equal(bk.starts_at.toISOString(), target.startsAt);
  assert.equal(bk.status, 'confirmed', 'الحالة تحفظ عبر النقل');
});

test('نطاق المورد: حدث مورد يتعارض مع مسربه وحجوزات NULL فقط، لا المسرب الآخر', async () => {
  const sc = await scene({ withResources: true });
  const slot = await firstSlot(sc);
  const b1 = await confirmedBooking(sc, slot, sc.r1.id);
  const b2 = await confirmedBooking(sc, slot, sc.r2.id);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, { resourceId: sc.r1.id });
  const start = new Date(slot);
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'res1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  assert.equal(r.conflictsOpened, 1, JSON.stringify(r));
  const item = (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items[0];
  assert.equal(item.bookingId, b1, 'حجز المورد الأول فقط');
  // حجب خارجي على مسرب المصدر لا يحجب المسرب الآخر: لحظة ثانية يحجبها حدث المورد
  // تبقى معروضة بمتبقٍّ من المسرب الآخر
  const target = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots.find((x) => x.startsAt !== slot);
  assert.ok(target, 'لحظة ثانية متاحة');
  const t = new Date(target.startsAt);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'res2', dtstart: z(t.toISOString()), dtend: z(new Date(+t + 30 * 60000).toISOString()) }]) });
  const after = (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots;
  const merged = after.find((x) => x.startsAt === target.startsAt);
  assert.ok(merged && merged.remaining === 1, `المسرب الآخر متاح بمتبقٍّ 1 — got ${JSON.stringify(merged)}`);
});

test('ICS معيب: تواريخ عائمة بلا Z وأحداث ناقصة تُرفض 400', async () => {
  const sc = await scene();
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const floating = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'f1', dtstart: '20261130T100000', dtend: '20261130T103000' }]) });
  assert.equal(floating.error, 400);
  const missing = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: 'BEGIN:VEVENT\nUID:x\nEND:VEVENT' });
  assert.equal(missing.error, 400);
  const reversed = await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'rv', dtstart: '20261130T103000Z', dtend: '20261130T100000Z' }]) });
  assert.equal(reversed.error, 400);
});

test('عزل المستأجرين: مصادر وأحداث وبنود مستأجر لا تظهر لغيره', async () => {
  const sc = await scene();
  const slot = await firstSlot(sc);
  await confirmedBooking(sc, slot);
  const src = await repo.addExternalCalendarSource(sc.user, sc.s.tenantId, sc.prod.product.id, {});
  const start = new Date(slot);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, src.source.id, { icsText: ics([{ uid: 'iso1', dtstart: z(start.toISOString()), dtend: z(new Date(+start + 30 * 60000).toISOString()) }]) });
  const s2 = await repo.signup({ email: `ecalother${++n}@x.test`, password: 'test-only-password', businessName: 'Other' });
  const u2 = await repo.userByToken(s2.token);
  u2._sessionHash = tokenHash(s2.token); u2.sigTenant = s2.tenantId;
  u2.tenantSig = await repo.issueTenantContext(s2.token, s2.tenantId);
  const items = await repo.listReconciliationItems(u2, s2.tenantId, {});
  assert.equal(items.items.length, 0);
  const imp = await repo.importExternalCalendar(u2, s2.tenantId, src.source.id, { icsText: ics([{ uid: 'x', dtstart: '20261201T100000Z', dtend: '20261201T103000Z' }]) });
  assert.equal(imp.error, 404, 'مصدر غيره غير مرئي');
});
