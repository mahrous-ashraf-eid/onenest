import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 108: جداول لكل مورد — نوافذ المورد تقيّد مسربه، بلا محددة = نطاق الخدمة،
// تعتيم المورد يقفل مسربه فقط، الاختيار الصريح يُتحقق من جدول المورد.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5512';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

const cairoHour = (iso) => +new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(new Date(iso));
const ALL_WD = [0, 1, 2, 3, 4, 5, 6];

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function setup(email) {
  const s = (await (await post('/api/signup', { email, password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  // نطاق الخدمة: كل الأيام 10:00-16:00
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 960 })) }, s.token);
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;
  return { s, prod, r1, r2 };
}
const slotsOf = async (s, prod) =>
  (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, s.token)).json()).slots;

test('نوافذ مورد محددة تقيّد مسربه؛ بلا محددة يرث نطاق الخدمة؛ المتبقي مجموع المسارب', async () => {
  const { s, prod, r1 } = await setup('sched1@x.com');
  // د. أحمد: صباحًا فقط (10:00-13:00) بجدول محدد؛ د. سارة: بلا محدد = نطاق الخدمة
  const wr = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { resourceId: r1.id, windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 780 })) }, s.token);
  assert.equal(wr.status, 200);
  const slots = await slotsOf(s, prod);
  assert.ok(slots.length > 0, 'خانات معروضة');
  for (const sl of slots) {
    const h = cairoHour(sl.startsAt);
    if (h < 13) assert.equal(sl.remaining, 2, `صباحًا مسربان (${sl.startsAt})`);
    else assert.equal(sl.remaining, 1, `بعد الظهر مسرب واحد فقط — د. سارة (${sl.startsAt})`);
  }
  assert.ok(slots.some((sl) => cairoHour(sl.startsAt) >= 14), 'خانات مسائية موجودة من نطاق الخدمة');
});

test('تعتيم مورد يقفل مسربه فقط؛ تعتيم نطاق الخدمة يقفل الجميع', async () => {
  const { s, prod, r1 } = await setup('sched2@x.com');
  const day = new Date(Date.now() + 86400000);
  const dstr = day.toISOString().slice(0, 10);
  // تعتيم د. أحمد غدًا 10:00-11:00 بتوقيت صريح (+02:00 القاهرة شتاءً)
  const bo = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { resourceId: r1.id, startsAt: `${dstr}T10:00:00+02:00`, endsAt: `${dstr}T11:00:00+02:00`, reason: 'اجتماع' }, s.token);
  assert.equal(bo.status, 201, JSON.stringify(await bo.json?.() ?? {}));
  const slots = await slotsOf(s, prod);
  // القاهرة UTC+2: 10:00 محلي = 08:00Z
  const slotAtLocal = (h, m = 0) => slots.find((sl) => sl.startsAt === new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h - 2, m)).toISOString());
  assert.equal(slotAtLocal(10)?.remaining, 1, 'تعتيم المورد: متبقٍّ واحد (سارة فقط)');
  assert.equal(slotAtLocal(11)?.remaining, 2, 'بعد التعتيم مسربان');
  // تعتيم نطاق الخدمة 15:00-16:00 يقفل الجميع
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { startsAt: `${dstr}T15:00:00+02:00`, endsAt: `${dstr}T16:00:00+02:00`, reason: 'إغلاق' }, s.token);
  const slots2 = await slotsOf(s, prod);
  const slotAtLocal2 = (h, m = 0) => slots2.find((sl) => sl.startsAt === new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h - 2, m)).toISOString());
  assert.equal(slotAtLocal2(15), undefined, 'تعتيم النطاق يزيل الخانة من كل المسارب');
});

test('الاختيار الصريح يُتحقق من جدول المورد؛ التلقائي يختار المسرب الذي يعرض الخانة', async () => {
  const { s, prod, r1, r2 } = await setup('sched3@x.com');
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { resourceId: r1.id, windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 780 })) }, s.token);
  const slots = await slotsOf(s, prod);
  const evening = slots.find((sl) => cairoHour(sl.startsAt) >= 14);
  assert.ok(evening, 'خانة مسائية متاحة');
  // صريح على د. أحمد (لا يعمل مساءً) مرفوض
  const bad = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'أ', phone: '01', startsAt: evening.startsAt, resourceId: r1.id, externalEventId: 'ev-s31' }, s.token);
  assert.equal(bad.status, 409, 'مورد لا يعرض الخانة يرفض الحجز الصريح');
  // تلقائي: يُسند لد. سارة
  const auto = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ب', phone: '02', startsAt: evening.startsAt, externalEventId: 'ev-s32' }, s.token);
  assert.equal(auto.status, 201);
  assert.equal((await auto.json()).booking.resourceId, r2.id, 'التعيين التلقائي اختار من يعرض الخانة');
  // صريح على د. سارة لنفس الخانة الآن ممتلئ
  const full = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ج', phone: '03', startsAt: evening.startsAt, resourceId: r2.id, externalEventId: 'ev-s33' }, s.token);
  assert.equal(full.status, 409, 'مسرب ممتلئ يرفض');
});

test('استبدال نوافذ نطاق مورد لا يمس نطاق الخدمة ولا الموارد الآخرين', async () => {
  const { s, prod, r1, r2 } = await setup('sched4@x.com');
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { resourceId: r1.id, windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 780 })) }, s.token);
  // استبدال نطاق د. أحمد بساعة واحدة فقط
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { resourceId: r1.id, windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 660 })) }, s.token);
  const setupData = (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/setup`, s.token)).json());
  const wide = setupData.windows.filter((w) => !w.resourceId);
  const own1 = setupData.windows.filter((w) => w.resourceId === r1.id);
  const own2 = setupData.windows.filter((w) => w.resourceId === r2.id);
  assert.equal(wide.length, 7, 'نوافذ نطاق الخدمة باقية');
  assert.equal(own1.length, 7, 'نوافذ المورد مستبدلة');
  assert.equal(own1[0].endMin, 660, 'النافذة الجديدة ساعة واحدة');
  assert.equal(own2.length, 0, 'لا نوافذ محددة للمورد الآخر');
  const slots = await slotsOf(s, prod);
  const h11 = slots.filter((sl) => cairoHour(sl.startsAt) === 11);
  assert.ok(h11.length && h11.every((sl) => sl.remaining === 1), '11:00 مسرب واحد بعد تضييق د. أحمد');
});

test('مورد أجنبي في الجدول مرفوض', async () => {
  const { s, prod } = await setup('sched5@x.com');
  const other = (await (await post('/api/signup', { email: 'sched6@x.com', password: 'password123', businessName: 'أخرى' })).json());
  const prod2 = (await (await post(`/api/tenants/${other.tenantId}/products`,
    { title: 'كشف', price: 100, kind: 'service', durationMinutes: 30 }, other.token)).json()).product;
  const foreign = (await (await post(`/api/tenants/${other.tenantId}/services/${prod2.id}/resources`, { name: 'غريب' }, other.token)).json()).resource;
  const bad1 = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { resourceId: foreign.id, windows: [{ weekday: 1, startMin: 600, endMin: 660 }] }, s.token);
  assert.equal(bad1.status, 404, 'نافذة لمورد أجنبي مرفوضة');
  const bad2 = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { resourceId: foreign.id, startsAt: '2027-01-01T10:00:00+02:00', endsAt: '2027-01-01T11:00:00+02:00' }, s.token);
  assert.equal(bad2.status, 404, 'تعتيم لمورد أجنبي مرفوض');
});

test('تحويل الحجوزات القديمة (NULL) عند إضافة الموارد: لا سعة صامتة إضافية أبدًا', async () => {
  // خدمة بلا موارد: مسرب ضمني بسعة 1
  const s = (await (await post('/api/signup', { email: 'legacy1@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 960 })) }, s.token);
  const before = await slotsOf(s, prod);
  const S = before[0].startsAt, S2 = before[1].startsAt;
  // حجزان قديمان على المسرب الضمني: واحد مؤكد وواحد معلَّق
  const b1 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'قديم مؤكد', phone: '01111111111', startsAt: S, externalEventId: 'ev-lg1' }, s.token)).json()).booking;
  await post(`/api/tenants/${s.tenantId}/bookings/${b1.id}/confirm`, {}, s.token);
  const b2 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'قديم معلق', phone: '01222222222', startsAt: S2, externalEventId: 'ev-lg2' }, s.token)).json()).booking;

  // إضافة أول مورد: الحجوزات القديمة تشغل مسربه — لا متبقي على نفس اللحظات
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const after1 = await slotsOf(s, prod);
  assert.equal(after1.find((x) => x.startsAt === S), undefined, 'الحجز المؤكد القديم يملأ المسرب الأول');
  assert.equal(after1.find((x) => x.startsAt === S2), undefined, 'الحجز المعلَّق القديم يملأ المسرب الأول');
  const dup = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'متسلل', phone: '01333333333', startsAt: S, externalEventId: 'ev-lg3' }, s.token);
  assert.equal(dup.status, 409, 'لا حجز ثانٍ لنفس الطبيب على نفس اللحظة — سيناريو المراجع');

  // مورد ثانٍ: لحظة S تستعيد متبقيًا واحدًا (مسرب سارة فارغ) والتعيين التلقائي يذهب لسارة
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;
  const after2 = await slotsOf(s, prod);
  assert.equal(after2.find((x) => x.startsAt === S)?.remaining, 1, 'مسرب واحد فارغ على S');
  assert.equal(after2.find((x) => x.startsAt === S2)?.remaining, 1, 'القديم يشغل مسربًا واحدًا فقط — سارة فارغة على S2');
  const b3 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'جديد', phone: '01444444444', startsAt: S, externalEventId: 'ev-lg4' }, s.token)).json()).booking;
  assert.equal(b3.resourceId, r2.id, 'التلقائي يختار المسرب الفارغ');
  const full = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'زائد', phone: '01555555555', startsAt: S, externalEventId: 'ev-lg5' }, s.token);
  assert.equal(full.status, 409, 'بعد امتلاء المسربين: 409');

  // دورة الحياة: تأكيد الجديد، إلغاء القديم المؤكد يحرر مسربه فقط، تأكيد القديم المعلق يمر بمساره
  const cf = await post(`/api/tenants/${s.tenantId}/bookings/${b3.id}/confirm`, {}, s.token);
  assert.equal(cf.status, 200, 'تأكيد حجز المسرب الثاني');
  await post(`/api/tenants/${s.tenantId}/bookings/${b1.id}/cancel`, { reason: 'اعتذار' }, s.token);
  const after3 = await slotsOf(s, prod);
  assert.equal(after3.find((x) => x.startsAt === S)?.remaining, 1, 'إلغاء القديم يحرر مسربًا واحدًا');
  const cf2 = await post(`/api/tenants/${s.tenantId}/bookings/${b2.id}/confirm`, {}, s.token);
  assert.equal(cf2.status, 200, 'تأكيد القديم المعلق على مسربه الضمني');
  const after4 = await slotsOf(s, prod);
  assert.equal(after4.find((x) => x.startsAt === S2)?.remaining, 1, 'بعد تأكيد القديم: مسربه ممتلئ وسارة فارغة');
});

test('فائض قديم فوق السعة يخفي الخانة ولا يمنح سعة', async () => {
  // حقن حجزين قديمين على مسرب ضمني بسعة 1 (تجاوز تاريخي)، ثم مورد واحد
  const s = (await (await post('/api/signup', { email: 'legacy2@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: ALL_WD.map((weekday) => ({ weekday, startMin: 600, endMin: 960 })) }, s.token);
  const S = (await slotsOf(s, prod))[0].startsAt;
  const startsMs = +new Date(S);
  for (const [bid, ev] of [['bk_lx1', 'ev-lx1'], ['bk_lx2', 'ev-lx2']])
    await pools.adminPool.query(
      `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id, status)
       values ($1,$2,$3,null,'م','0',$4,$5,$6,'confirmed')`,
      [bid, s.tenantId, prod.id, new Date(startsMs), new Date(startsMs + 1800000), ev]);
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token);
  const slots = await slotsOf(s, prod);
  assert.equal(slots.find((x) => x.startsAt === S), undefined, 'فائض قديم على المسرب الأول يخفي الخانة');
  const other = slots.filter((x) => x.startsAt !== S);
  assert.ok(other.length > 0 && other.every((x) => x.remaining === 1), 'باقي الخانات بطبيعتها');
});
