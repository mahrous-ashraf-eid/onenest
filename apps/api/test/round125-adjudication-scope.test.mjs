import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 125: مراجعة 124 — الإغلاق الآلي ليس حسمًا: البند المُغلق آليًا يعود للظهور
// عند عودة نفس التعارض حرفيًا؛ حسم التاجر وحده يقمع، وعلى وقائع التعارض كاملة
// (فترة الحدث وفترة الحجز) — تحرّك الحجز منذ الحسم يجعله تعارضًا جديدًا.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5521';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;
before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => { await pools.stop(); });

const ics = (events) => 'BEGIN:VCALENDAR\n' + events.map((e) =>
  `BEGIN:VEVENT\nUID:${e.uid}\nDTSTART:${e.dtstart}\nDTEND:${e.dtend}\n${e.status ? `STATUS:${e.status}\n` : ''}SUMMARY:x\nEND:VEVENT`).join('\n') + '\nEND:VCALENDAR';
const z = (iso) => iso.replace(/[-:]/g, '').replace('.000', '');
const half = (t) => z(new Date(+new Date(t) + 30 * 60000).toISOString());

async function scene() {
  const s = await repo.signup({ email: `adj${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.setTenantTimezone(user, s.tenantId, { timezone: 'Africa/Cairo' });
  const prod = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  await repo.setServiceAvailability(user, s.tenantId, prod.product.id, { windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 540, endMin: 1020 })) });
  const src = await repo.addExternalCalendarSource(user, s.tenantId, prod.product.id, {});
  return { s, user, prod, src };
}
const imp = (sc, events) => repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id, { icsText: ics(events) });
const openItems = async (sc) => (await repo.listReconciliationItems(sc.user, sc.s.tenantId, {})).items;
const book = async (sc, startsAt) => {
  const b = await repo.createBooking(sc.user, sc.s.tenantId, { productId: sc.prod.product.id, customerName: 'م', phone: '01012345678', startsAt, externalEventId: 'm-' + (++n) });
  assert.equal(b.error, undefined, JSON.stringify(b));
  await repo.transitionBooking(sc.user, sc.s.tenantId, b.booking.id, 'confirm');
  return b.booking;
};
const slotsOf = async (sc) => (await repo.listServiceSlots(sc.user, sc.s.tenantId, sc.prod.product.id)).slots.map((x) => x.startsAt);

test('سيناريو B للمراجع: إغلاق آلي بالحذف ثم عودة الحدث نفسه حرفيًا فوق الحجز — يُعاد فتح البند', async () => {
  const sc = await scene();
  const [t1] = await slotsOf(sc);
  await book(sc, t1);
  const doc = [{ uid: 'sb', dtstart: z(t1), dtend: half(t1) }];
  await imp(sc, doc); // بند مفتوح — لا حسم من التاجر
  let r = await imp(sc, []); // حذف — إغلاق آلي فقط
  assert.equal(r.removed, 1);
  assert.equal(r.conflictsClosed, 1);
  assert.equal((await openItems(sc)).length, 0);
  r = await imp(sc, doc); // عودة الحدث نفسه بنفس الفترة
  assert.equal(r.conflictsOpened, 1, 'لا حسم تجاري سابق — التعارض يظهر من جديد');
  assert.equal((await openItems(sc)).length, 1);
  const rows = (await pools.adminPool.query('select status, resolved_by from booking_reconciliation where tenant_id=$1 order by created_at', [sc.s.tenantId])).rows;
  assert.deepEqual(rows.map((x) => [x.status, x.resolved_by]), [['dismissed', 'system'], ['open', null]]);
});

test('حسم التاجر يقمع التطابق الحرفي حتى عبر حذف وإحياء، لكن تحرّك الحجز يجعله تعارضًا جديدًا', async () => {
  const sc = await scene();
  const [t1, t2] = await slotsOf(sc);
  const b = await book(sc, t1);
  // حدث طويل يغطي t1 وt2 معًا حتى يبقى متداخلًا بعد تحريك الحجز
  const longEnd = z(new Date(+new Date(t2) + 30 * 60000).toISOString());
  const doc = [{ uid: 'mj', dtstart: z(t1), dtend: longEnd }];
  await imp(sc, doc);
  const item = (await openItems(sc))[0];
  const res = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'تنسيق هاتفي' });
  assert.equal(res.error, undefined, JSON.stringify(res));
  let r = await imp(sc, []);
  assert.equal(r.removed, 1, 'الحذف بعد الحسم لا يفتح شيئًا');
  r = await imp(sc, doc); // إحياء بنفس وقائع التعارض المحسومة تجاريًا
  assert.equal(r.conflictsOpened, 0, 'حسم التاجر على نفس الوقائع يقمع');
  // الحجز تحرّك منذ الحسم (يحاكيه التحديث المباشر — لا واجهة نقل خارج إعادة الجدولة)
  await pools.adminPool.query('update bookings set starts_at=$3, ends_at=$4 where id=$1 and tenant_id=$2',
    [b.id, sc.s.tenantId, t2, new Date(+new Date(t2) + 30 * 60000).toISOString()]);
  r = await imp(sc, doc); // نفس فترة الحدث لكن فترة الحجز تغيّرت
  assert.equal(r.conflictsOpened, 1, 'الحجز في موضع مختلف — تعارض جديد مادي رغم تطابق فترة الحدث');
  assert.equal((await openItems(sc)).length, 1);
});

test('حسم التاجر ثم تغيّر فترة الحدث بعيدًا وعودته إلى الفترة المحسومة حرفيًا — يبقى مقموعًا', async () => {
  const sc = await scene();
  const [t1, t2, t3] = await slotsOf(sc);
  await book(sc, t1);
  const orig = [{ uid: 'cyc', dtstart: z(t1), dtend: half(t1) }];
  await imp(sc, orig);
  const item = (await openItems(sc))[0];
  await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'أبقينا الحجز' });
  let r = await imp(sc, [{ uid: 'cyc', dtstart: z(t3), dtend: half(t3) }]); // ابتعد بعيدًا
  assert.equal(r.conflictsOpened, 0, 'لا تعارض على t3');
  r = await imp(sc, orig); // عاد إلى الفترة المحسومة حرفيًا
  assert.equal(r.conflictsOpened, 0, 'نفس وقائع الحسم التجاري — لا إزعاج');
  assert.equal((await openItems(sc)).length, 0);
});

test('تغيّر فترة الحجز وحده (بنفس فترة الحدث) يكفي لإثارة بند جديد بعد حسم تجاري', async () => {
  const sc = await scene();
  const [t1, t2] = await slotsOf(sc);
  const b = await book(sc, t1);
  const longEnd = z(new Date(+new Date(t2) + 30 * 60000).toISOString());
  const doc = [{ uid: 'bk', dtstart: z(t1), dtend: longEnd }];
  await imp(sc, doc);
  const item = (await openItems(sc))[0];
  await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'مقبول' });
  await pools.adminPool.query('update bookings set starts_at=$3, ends_at=$4 where id=$1 and tenant_id=$2',
    [b.id, sc.s.tenantId, t2, new Date(+new Date(t2) + 30 * 60000).toISOString()]);
  const r = await imp(sc, doc);
  assert.equal(r.conflictsOpened, 1, 'موضع الحجز جزء من وقائع الحسم');
});

test('تباين مساري الإزالة: إلغاء STATUS:CANCELLED ثم عودة (يفتح) مقابل حسم تاجر مطابق (يُقمع)', async () => {
  const sc = await scene();
  const [t1] = await slotsOf(sc);
  await book(sc, t1);
  const doc = [{ uid: 'cx', dtstart: z(t1), dtend: half(t1) }];
  await imp(sc, doc);
  assert.equal((await openItems(sc)).length, 1, 'بند مفتوح بلا حسم');
  let r = await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id,
    { icsText: ics([{ uid: 'cx', dtstart: z(t1), dtend: half(t1), status: 'CANCELLED' }]) });
  assert.equal(r.removed, 1, 'الإلغاء يزيل الحجب');
  assert.equal(r.conflictsClosed, 1, 'إغلاق آلي فقط');
  r = await imp(sc, doc); // عودة الحدث نفسه حرفيًا
  assert.equal(r.conflictsOpened, 1, 'لا حسم تجاري — التعارض يعود للظهور');
  assert.equal((await openItems(sc)).length, 1);
  // والآن حسم تاجر حقيقي على نفس الوقائع، ثم إلغاء وعودة — يُقمع
  const item = (await openItems(sc))[0];
  await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'تنسيق هاتفي' });
  await repo.importExternalCalendar(sc.user, sc.s.tenantId, sc.src.source.id,
    { icsText: ics([{ uid: 'cx', dtstart: z(t1), dtend: half(t1), status: 'CANCELLED' }]) });
  r = await imp(sc, doc);
  assert.equal(r.conflictsOpened, 0, 'حسم التاجر المطابق يقمع حتى عبر إلغاء وعودة');
  assert.equal((await openItems(sc)).length, 0);
});
