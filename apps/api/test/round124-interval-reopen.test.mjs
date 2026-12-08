import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 124: مراجعة 123 — القمع بالزوج وحده يخفي تعارضًا جديدًا ماديًا. الحسم
// التاريخي يُحفظ، لكن فترة مُغيَّرة متداخلة مع نفس الحجز تفتح بندًا جديدًا؛
// القمع فقط عند تطابق الفترة مع الفترة المحسومة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5520';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;
before(async () => { pools = await bootDb({ fresh: true, owner: true }); repo = new Repo(pools); });
after(async () => { await pools.stop(); });

const ics = (events) => 'BEGIN:VCALENDAR\n' + events.map((e) =>
  `BEGIN:VEVENT\nUID:${e.uid}\nDTSTART:${e.dtstart}\nDTEND:${e.dtend}\nSUMMARY:x\nEND:VEVENT`).join('\n') + '\nEND:VCALENDAR';
const z = (iso) => iso.replace(/[-:]/g, '').replace('.000', '');
const half = (t) => z(new Date(+new Date(t) + 30 * 60000).toISOString());

async function scene() {
  const s = await repo.signup({ email: `reopen${++n}@x.test`, password: 'test-only-password', businessName: 'Clinic' });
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

test('ابتعاد ثم عودة بفترة مختلفة متداخلة مع نفس الحجز: بند جديد يفتح والتاريخ محفوظ', async () => {
  const sc = await scene();
  const [t1, t2, t3, t4] = await slotsOf(sc);
  await book(sc, t3);
  await imp(sc, [{ uid: 'mv', dtstart: z(t1), dtend: half(t1) }]); // على t1 — لا تعارض
  let r = await imp(sc, [{ uid: 'mv', dtstart: z(t3), dtend: half(t3) }]); // انتقل إلى t3 — تعارض
  assert.equal(r.conflictsOpened, 1);
  r = await imp(sc, [{ uid: 'mv', dtstart: z(t4), dtend: half(t4) }]); // ابتعد إلى t4 — يُغلق آليًا
  assert.equal(r.conflictsClosed, 1, JSON.stringify(r));
  assert.equal((await openItems(sc)).length, 0);
  r = await imp(sc, [{ uid: 'mv', dtstart: z(t2), dtend: half(t2) }]); // عاد إلى t2 — لا تعارض مع t3
  assert.equal(r.conflictsOpened, 0);
  r = await imp(sc, [{ uid: 'mv', dtstart: z(t3), dtend: half(t3) }]); // عاد إلى فترة تتداخل مع الحجز
  assert.equal(r.conflictsOpened, 1, 'تعارض جديد مادي — لا يُقمع بالزوج');
  assert.equal((await openItems(sc)).length, 1);
  const all = (await pools.adminPool.query('select status from booking_reconciliation where tenant_id=$1 order by created_at', [sc.s.tenantId])).rows;
  assert.deepEqual(all.map((x) => x.status), ['dismissed', 'open'], 'الحسم التاريخي محفوظ والبند الجديد مستقل');
});

test('العودة إلى الفترة الأصلية بعد ابتعاد تفتح بندًا: الإغلاق الآلي (system) لا يقمع إطلاقًا', async () => {
  const sc = await scene();
  const [t1, t2] = await slotsOf(sc);
  await book(sc, t1);
  await imp(sc, [{ uid: 'orig', dtstart: z(t1), dtend: half(t1) }]); // تعارض على t1
  let r = await imp(sc, [{ uid: 'orig', dtstart: z(t2), dtend: half(t2) }]); // ابتعد — أُغلق آليًا على فترة t2
  assert.equal(r.conflictsClosed, 1);
  r = await imp(sc, [{ uid: 'orig', dtstart: z(t1), dtend: half(t1) }]); // عاد إلى الأصلية
  assert.equal(r.conflictsOpened, 1, 'الفترة الأصلية لم تُحسم أبدًا — تُعاد إثارتها');
});

test('حسم التاجر على فترة يقمع الإعادة المتطابقة فقط؛ الفترة المُغيَّرة المتداخلة تفتح بندًا جديدًا', async () => {
  const sc = await scene();
  const [t1, t2] = await slotsOf(sc);
  const b = await book(sc, t1);
  await imp(sc, [{ uid: 'dj', dtstart: z(t1), dtend: half(t1) }]);
  const item = (await openItems(sc))[0];
  const res = await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'العميل أكد هاتفيًا' });
  assert.equal(res.error, undefined, JSON.stringify(res));
  let r = await imp(sc, [{ uid: 'dj', dtstart: z(t1), dtend: half(t1) }]); // نفس الفترة المحسومة
  assert.equal(r.conflictsOpened, 0, 'الإعادة المتطابقة لا تزعج التاجر');
  assert.equal((await openItems(sc)).length, 0);
  r = await imp(sc, [{ uid: 'dj', dtstart: z(t2), dtend: half(t2) }]); // فترة مُغيَّرة لا تتداخل
  assert.equal(r.conflictsOpened, 0);
  // فترة مُغيَّرة تتداخل مع نفس الحجز (انزياح 15 دقيقة داخل الحجز)
  const shifted = new Date(+new Date(t1) + 15 * 60000).toISOString();
  r = await imp(sc, [{ uid: 'dj', dtstart: z(shifted), dtend: half(shifted) }]);
  assert.equal(r.conflictsOpened, 1, 'حسم التوقيت القديم لا يجيز الفترة المُغيَّرة المتداخلة');
  assert.equal((await openItems(sc)).length, 1);
});

test('الإزالة ثم الإحياء: نفس الفترة يُقمع، فترة مختلفة متداخلة تفتح', async () => {
  const sc = await scene();
  const [t1, t2] = await slotsOf(sc);
  await book(sc, t1);
  await imp(sc, [{ uid: 'rv', dtstart: z(t1), dtend: half(t1) }]);
  const item = (await openItems(sc))[0];
  await repo.resolveReconciliation(sc.user, sc.s.tenantId, item.id, 'dismiss', { note: 'أبقينا الحجز' });
  let r = await imp(sc, []); // إزالة
  assert.equal(r.removed, 1);
  r = await imp(sc, [{ uid: 'rv', dtstart: z(t1), dtend: half(t1) }]); // إحياء بنفس الفترة المحسومة
  assert.equal(r.conflictsOpened, 0, 'نفس الفترة المحسومة — لا إعادة فتح');
  r = await imp(sc, []); // إزالة ثانية
  assert.equal(r.removed, 1);
  const shifted = new Date(+new Date(t1) + 15 * 60000).toISOString();
  r = await imp(sc, [{ uid: 'rv', dtstart: z(shifted), dtend: half(shifted) }]); // إحياء بفترة مختلفة متداخلة
  assert.equal(r.conflictsOpened, 1, 'الفترة المختلفة تعارض جديد — يفتح');
});
