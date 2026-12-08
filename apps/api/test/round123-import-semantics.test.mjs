import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 123: مراجعة 122 — لغة اللقطة الكاملة للاستيراد: تغيّر التوقيت يحرّر القديم
// ويحجب الجديد ويُعيد تقييم البنود؛ الحذف/الإلغاء يزيل الحجب ويغلق البنود المفتوحة
// بملاحظة نظام؛ الإعادة المتطابقة بلا أثر؛ البند المحسوم لنفس الزوج لا يُعاد فتحه.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5519';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;
before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => { await pools.stop(); });

const ics = (events) => 'BEGIN:VCALENDAR\n' + events.map((e) =>
  `BEGIN:VEVENT\nUID:${e.uid}\n${e.dtstart ? `DTSTART:${e.dtstart}\nDTEND:${e.dtend}\n` : ''}${e.status ? `STATUS:${e.status}\n` : ''}SUMMARY:${e.summary || ''}\nEND:VEVENT`).join('\n') + '\nEND:VCALENDAR';
const z = (iso) => iso.replace(/[-:]/g, '').replace('.000', '');

async function scene() {
  const s = await repo.signup({ email: `snap${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  const av = await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) });
  assert.equal(av.error, undefined, JSON.stringify(av));
  const src = await repo.addExternalCalendarSource(user, s.tenantId, prod.product.id, {});
  assert.equal(src.error, undefined, JSON.stringify(src));
  return { s, user, prod, src };
}
const slotsOf = async (sc) => (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots.map((x) => x.startsAt);
const book = async (sc, startsAt) => {
  const b = await repo.createBooking(sc.user, sc.s.tenantId, { productId: sc.prod.product.id, customerName: 'مريض', phone: '01012345678', startsAt, externalEventId: 'm-' + (++n) });
  return b;
};

test('مراجعة 122 (المشهد المُبلغ): UID بتوقيت مُغيَّر — القديم يُحرَّر والجديد يُحجب ويُرفض الحجز عليه', async () => {
  const sc = await scene();
  const free = await slotsOf(sc);
  const t1 = free[0], t2 = free[1];
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 'mv', dtstart: z(t1), dtend: z(new Date(+new Date(t1) + 30 * 60000).toISOString()) }]) });
  assert.ok(!(await slotsOf(sc)).includes(t1), 'T1 محجوب بعد الاستيراد الأول');
  // تغيير التوقيت: نفس UID ينتقل إلى T2
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 'mv', dtstart: z(t2), dtend: z(new Date(+new Date(t2) + 30 * 60000).toISOString()) }]) });
  assert.equal(r.updated, 1, JSON.stringify(r));
  assert.equal(r.imported, 0);
  const after = await slotsOf(sc);
  assert.ok(after.includes(t1), 'T1 تحرّر');
  assert.ok(!after.includes(t2), 'T2 محجوب');
  const denied = await book(sc, t2);
  assert.equal(denied.error, 409, 'لا حجز على الفترة الجديدة');
  const allowed = await book(sc, t1);
  assert.equal(allowed.error, undefined, 'الحجز على T1 المحرّرة يمر');
});

test('التوقيت المُغيَّر يُعيد تقييم البنود: القديم غير المتداخل يُغلق بملاحظة نظام والجديد يفتح بندًا', async () => {
  const sc = await scene();
  const free = await slotsOf(sc);
  const t1 = free[0], t2 = free[1], t3 = free[2];
  // حجز مؤكد على t2، وحدث خارجي على t1 (بلا تعارض)
  const b = await book(sc, t2);
  const cf = await repo.transitionBooking(sc.user, sc.s.tenantId, b.booking.id, 'confirm');
  assert.equal(cf.error, undefined, JSON.stringify(cf));
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 're', dtstart: z(t1), dtend: z(new Date(+new Date(t1) + 30 * 60000).toISOString()) }]) });
  assert.equal((await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items.length, 0, 'لا تعارض بعد');
  // انقل الحدث إلى t2 — تعارض جديد يفتح بندًا
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 're', dtstart: z(t2), dtend: z(new Date(+new Date(t2) + 30 * 60000).toISOString()) }]) });
  assert.equal(r.conflictsOpened, 1, JSON.stringify(r));
  assert.equal((await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items.length, 1);
  // أعِده إلى t3 — البند المفتوح لم يعد متداخلًا: يُغلق بملاحظة نظام
  const r2 = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 're', dtstart: z(t3), dtend: z(new Date(+new Date(t3) + 30 * 60000).toISOString()) }]) });
  assert.equal(r2.conflictsClosed, 1, JSON.stringify(r2));
  assert.equal((await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items.length, 0);
  const note = (await pools.adminPool.query('select status, resolution_note from booking_reconciliation where tenant_id=$1', [sc.s.tenantId])).rows[0];
  assert.equal(note.status, 'dismissed');
  assert.ok(note.resolution_note.includes('تغيّر توقيت'), 'ملاحظة نظام صريحة');
});

test('الحذف من الملف يزيل الحجب ويغلق البند المفتوح آليًا؛ وعودة الحدث تعيد إثارة التعارض (الإغلاق الآلي ليس حسمًا)', async () => {
  const sc = await scene();
  const free = await slotsOf(sc);
  const t1 = free[0];
  const b = await book(sc, t1);
  await repo.transitionBooking(sc.user, sc.s.tenantId, b.booking.id, 'confirm');
  const doc = ics([{ uid: 'del', dtstart: z(t1), dtend: z(new Date(+new Date(t1) + 30 * 60000).toISOString()) }]);
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: doc });
  const item = (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items[0];
  assert.ok(item, 'بند مفتوح');
  // ملف بلا الحدث: إزالة
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([]) });
  assert.equal(r.removed, 1, JSON.stringify(r));
  assert.equal(r.conflictsClosed, 1);
  const row = (await pools.adminPool.query('select removed_at from external_busy_events where tenant_id=$1', [sc.s.tenantId])).rows[0];
  assert.ok(row.removed_at, 'الحجب أُزيل (تحرير الخانة نفسها مثبت في اختبار الإلغاء — هنا الحجز المؤكد يشغل الخانة أصلًا)');
  assert.equal((await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items.length, 0);
  // عودة الحدث: إحياء الصف نفسه؛ الإغلاق السابق كان آليًا (system) لا حسمًا من
  // التاجر — لذا التعارض يُعاد إثارته كبند جديد (مراجعة 124)، والتاريخ محفوظ
  const r2 = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: doc });
  assert.equal(r2.imported, 1, 'الصف يُحيا من جديد');
  assert.equal(r2.conflictsOpened, 1, 'الإغلاق الآلي لا يقمع — التعارض يعود للظهور');
  assert.ok(!(await slotsOf(sc)).includes(t1), 'الحجب يعود');
  assert.equal((await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items.length, 1);
  const hist = (await pools.adminPool.query('select resolved_by from booking_reconciliation where tenant_id=$1 order by created_at', [sc.s.tenantId])).rows;
  assert.deepEqual(hist.map((x) => x.resolved_by), ['system', null], 'الإغلاق الآلي موسوم system والبند الجديد مفتوح');
});

test('STATUS:CANCELLED يعامل كإزالة ولا يشترط أوقاتًا', async () => {
  const sc = await scene();
  const free = await slotsOf(sc);
  const t1 = free[0];
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 'cx', dtstart: z(t1), dtend: z(new Date(+new Date(t1) + 30 * 60000).toISOString()) }]) });
  assert.ok(!(await slotsOf(sc)).includes(t1));
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics([{ uid: 'cx', status: 'CANCELLED' }]) });
  assert.equal(r.removed, 1, JSON.stringify(r));
  assert.ok((await slotsOf(sc)).includes(t1), 'الإلغاء حرّر الخانة');
});

test('تكرار UID داخل الملف نفسه يُرفض 400', async () => {
  const sc = await scene();
  const free = await slotsOf(sc);
  const t1 = free[0], t2 = free[1];
  const doc = ics([{ uid: 'dup', dtstart: z(t1), dtend: z(new Date(+new Date(t1) + 30 * 60000).toISOString()) }, { uid: 'dup', dtstart: z(t2), dtend: z(new Date(+new Date(t2) + 30 * 60000).toISOString()) }]);
  const r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: doc });
  assert.equal(r.error, 400);
});
