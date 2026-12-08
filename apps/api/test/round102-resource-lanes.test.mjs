import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 102: الموارد كمسارات سعة — تعيين حتمي، سعة لكل مسرب، إقصاء المعطَّل، رفض مورد أجنبي.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5499';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('مسربان: السعة تتضاعف، التعيين الحتمي يملأ المسربين ثم يرفض الثالث', async () => {
  const s = (await (await post('/api/signup', { email: 'lanes@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, s.token);
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;

  // السعة المعروضة = capacityPerSlot (1) × مسربين = 2
  const slots = (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, s.token)).json()).slots;
  assert.equal(slots[0].remaining, 2, 'خانة بمسربين تعرض متبقي 2');

  const at = slots[0].startsAt;
  const b1 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'أ', phone: '01', startsAt: at, externalEventId: 'ev-l1' }, s.token)).json()).booking;
  const b2 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ب', phone: '02', startsAt: at, externalEventId: 'ev-l2' }, s.token)).json()).booking;
  assert.ok(b1.resourceId && b2.resourceId, 'التعيين التلقائي يملأ موردًا');
  assert.notEqual(b1.resourceId, b2.resourceId, 'مسربان مختلفان');
  assert.deepEqual([b1.resourceId, b2.resourceId].sort(), [r1.id, r2.id].sort());

  // الثالث على نفس الخانة مرفوض
  const b3 = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ج', phone: '03', startsAt: at, externalEventId: 'ev-l3' }, s.token);
  assert.equal(b3.status, 409, 'لا مسرب ثالث');

  // تعطيل مورد يعيد السعة لمسرب واحد
  await post(`/api/tenants/${s.tenantId}/services/resources/${r2.id}`, { active: false }, s.token);
  const slots2 = (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, s.token)).json()).slots;
  const same = slots2.find((x) => x.startsAt === slots[1].startsAt);
  assert.equal(same.remaining, 1, 'مورد معطَّل لا يحسب مسربًا');
});

test('تعيين صريح: مورد مؤكد يُحترم، مورد أجنبي/معطَّل مرفوض، وتضارب المسرب 409', async () => {
  const s = (await (await post('/api/signup', { email: 'explicit@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, s.token);
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;
  const slots = (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, s.token)).json()).slots;
  const at = slots[0].startsAt;

  // صريح على r1 ثم تكرار على r1 = 409، بينما r2 يمر
  const ok1 = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'أ', phone: '01', startsAt: at, externalEventId: 'ev-e1', resourceId: r1.id }, s.token);
  assert.equal(ok1.status, 201);
  const dup = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ب', phone: '02', startsAt: at, externalEventId: 'ev-e2', resourceId: r1.id }, s.token);
  assert.equal(dup.status, 409, 'نفس المورد نفس الخانة مرفوض');
  const ok2 = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ب', phone: '02', startsAt: at, externalEventId: 'ev-e2b', resourceId: r2.id }, s.token);
  assert.equal(ok2.status, 201, 'المورد الآخر متاح');

  // مورد معطَّل مرفوض صراحة
  await post(`/api/tenants/${s.tenantId}/services/resources/${r2.id}`, { active: false }, s.token);
  const off = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ج', phone: '03', startsAt: slots[1].startsAt, externalEventId: 'ev-e3', resourceId: r2.id }, s.token);
  assert.equal(off.status, 404, 'معطَّل مرفوض');

  // مورد من خدمة/مستأجر آخر مرفوض (لا يوجد بمعرف وهمي)
  const ghost = await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'د', phone: '04', startsAt: slots[1].startsAt, externalEventId: 'ev-e4', resourceId: 'srs_ghost' }, s.token);
  assert.equal(ghost.status, 404);

  // قائمة الحجوزات تعرض اسم المورد
  const list = (await (await get(`/api/tenants/${s.tenantId}/bookings`, s.token)).json()).bookings;
  assert.ok(list.some((b) => b.resourceName === 'د. أحمد'), 'اسم المورد ظاهر في القائمة');
});

test('تأكيد متوازٍ على مسربين: كلا التأكيدين ينجح (مثال المراجع المضاد)', async () => {
  const s = (await (await post('/api/signup', { email: 'parconf@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, s.token);
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;
  const slots = (await (await get(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, s.token)).json()).slots;
  const at = slots[0].startsAt;
  const b1 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'أ', phone: '01', startsAt: at, externalEventId: 'ev-p1', resourceId: r1.id }, s.token)).json()).booking;
  const b2 = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'ب', phone: '02', startsAt: at, externalEventId: 'ev-p2', resourceId: r2.id }, s.token)).json()).booking;
  const c1 = await post(`/api/tenants/${s.tenantId}/bookings/${b1.id}/confirm`, {}, s.token);
  const c2 = await post(`/api/tenants/${s.tenantId}/bookings/${b2.id}/confirm`, {}, s.token);
  assert.equal(c1.status, 200, 'تأكيد المسرب الأول');
  assert.equal(c2.status, 200, 'تأكيد المسرب الثاني لا يفشل بسبب الأول');
});

test('تضارب نفس المسرب عند التأكيد: تأكيدان متزامنان على مسرب واحد — واحد فقط يمر', async () => {
  const s = (await (await post('/api/signup', { email: 'race@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  // حجزان معلّقان على نفس المسرب والخانة مباشرة (يتجاوزان بوابة الإنشاء — مسار قديم/سباق)
  const start = new Date(Date.now() + 3 * 86400000), end = new Date(+start + 1800000);
  for (const [bid, ev] of [['bk_race1', 'ev-r1'], ['bk_race2', 'ev-r2']])
    await pools.adminPool.query(
      `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
       values ($1,$2,$3,$4,'م','0',$5,$6,$7)`, [bid, s.tenantId, prod.id, r1.id, start, end, ev]);
  const [x1, x2] = await Promise.all([
    post(`/api/tenants/${s.tenantId}/bookings/bk_race1/confirm`, {}, s.token),
    post(`/api/tenants/${s.tenantId}/bookings/bk_race2/confirm`, {}, s.token)]);
  const oks = [x1.status, x2.status].filter((v) => v === 200).length;
  assert.equal(oks, 1, `تأكيد واحد فقط على المسرب (وجد ${oks})`);

  // مسرب NULL الضمني: حجز بلا مورد لا يتشارك السعة مع مسرب r1
  await pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_null1',$1,$2,'م','0',$3,$4,'ev-n1')`, [s.tenantId, prod.id, start, end]);
  const cn = await post(`/api/tenants/${s.tenantId}/bookings/bk_null1/confirm`, {}, s.token);
  assert.equal(cn.status, 200, 'مسرب NULL مستقل عن مسرب المورد');
});

test('المفتاح المركب: قاعدة البيانات ترفض موردًا من منتج آخر، والتعطيل يُظهر عدد الحجوزات القادمة', async () => {
  const s = (await (await post('/api/signup', { email: 'fkcomp@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const p1 = (await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  const p2 = (await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'استشارة', price: 500, kind: 'service', durationMinutes: 60 }, s.token)).json()).product;
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${p1.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  // حجز p2 بمورد p1 — يجب أن يكسر المفتاح المركب حتى بتجاوز التطبيق
  await assert.rejects(pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_x1',$1,$2,$3,'م','0', now() + interval '3 day', now() + interval '3 day 30 minutes','ev-x1')`,
    [s.tenantId, p2.id, r1.id]), /foreign key|bookings_resource_fk/, 'مورد منتج آخر مرفوض قاعديًا');

  // التعطيل مع حجز قادم: العدد يظهر ولا إلغاء تلقائي
  await post(`/api/tenants/${s.tenantId}/services/${p1.id}/availability`, { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, s.token);
  const slots = (await (await get(`/api/tenants/${s.tenantId}/services/${p1.id}/slots`, s.token)).json()).slots;
  await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: p1.id, customerName: 'م', phone: '01', startsAt: slots[0].startsAt, externalEventId: 'ev-d1', resourceId: r1.id }, s.token);
  const off = await (await post(`/api/tenants/${s.tenantId}/services/resources/${r1.id}`, { active: false }, s.token)).json();
  assert.equal(off.affectedFutureBookings, 1, 'عدد الحجوزات القادمة المتأثرة يُعاد');
  const still = await pools.adminPool.query("select status from bookings where external_event_id = 'ev-d1'");
  assert.equal(still.rows[0].status, 'pending_confirm', 'لا إلغاء تلقائي');
});

test('بدايات متداخلة غير متساوية على مسرب واحد: القفل على المسرب يُسلسلها — تأكيد واحد فقط', async () => {
  const s = (await (await post('/api/signup', { email: 'overlap@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  // حجزان متداخلان ببدايتين مختلفتين (10:00-10:30 و10:15-10:45) على نفس المسرب — حقن مباشر
  const base = Date.now() + 4 * 86400000;
  await pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_ov1',$1,$2,$3,'م','0',$4,$5,'ev-ov1')`, [s.tenantId, prod.id, r1.id, new Date(base), new Date(base + 1800000)]);
  await pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_ov2',$1,$2,$3,'م','0',$4,$5,'ev-ov2')`, [s.tenantId, prod.id, r1.id, new Date(base + 900000), new Date(base + 2700000)]);
  const [x1, x2] = await Promise.all([
    post(`/api/tenants/${s.tenantId}/bookings/bk_ov1/confirm`, {}, s.token),
    post(`/api/tenants/${s.tenantId}/bookings/bk_ov2/confirm`, {}, s.token)]);
  const oks = [x1.status, x2.status].filter((v) => v === 200).length;
  assert.equal(oks, 1, `بدايات غير متساوية متداخلة: تأكيد واحد فقط يمر (وجد ${oks})`);
});

test('تسابق إنشاء/تأكيد: pending يحجز في كل البوابات — لا تجاوز سعة مهما تداخل القفلان', async () => {
  const s = (await (await post('/api/signup', { email: 'race2@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 900 }] }, s.token);
  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${prod.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  // خانة ثلاثاء قادمة داخل النافذة
  const now = Date.now();
  const d = new Date(now + 86400000);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  const startsMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0); // 10:00 Cairo
  // B0 pending مباشر (محاكاة مسار لم يمر ببوابات الإنشاء)
  await pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_rc0',$1,$2,$3,'م','0',$4,$5,'ev-rc0')`, [s.tenantId, prod.id, r1.id, new Date(startsMs), new Date(startsMs + 1800000)]);
  // تزامن: تأكيد B0 + إنشاء B1 على نفس الخانة + إنشاء B2 على نفس الخانة
  const [cf, c1, c2] = await Promise.all([
    post(`/api/tenants/${s.tenantId}/bookings/bk_rc0/confirm`, {}, s.token),
    post(`/api/tenants/${s.tenantId}/bookings`, { productId: prod.id, customerName: 'أ', phone: '01', startsAt: new Date(startsMs).toISOString(), externalEventId: 'ev-rc1' }, s.token),
    post(`/api/tenants/${s.tenantId}/bookings`, { productId: prod.id, customerName: 'ب', phone: '02', startsAt: new Date(startsMs).toISOString(), externalEventId: 'ev-rc2' }, s.token)]);
  assert.equal(cf.status, 200, 'تأكيد B0 يمر');
  assert.equal(c1.status, 409, 'إنشاء متزامن 1 مرفوض — pending يحجز الخانة');
  assert.equal(c2.status, 409, 'إنشاء متزامن 2 مرفوض — pending يحجز الخانة');
  const n = await pools.adminPool.query(
    `select count(*)::int c from bookings where tenant_id = $1 and product_id = $2 and resource_id = $3
     and status in ('pending_confirm','confirmed') and starts_at < $5 and ends_at > $4`,
    [s.tenantId, prod.id, r1.id, new Date(startsMs).toISOString(), new Date(startsMs + 1800000).toISOString()]);
  assert.equal(n.rows[0].c, 1, 'الإشغال الفعلي على المسرب = السعة تمامًا');
  const nc = await pools.adminPool.query(
    `select count(*)::int c from bookings where tenant_id = $1 and product_id = $2 and resource_id = $3
     and status = 'confirmed' and starts_at < $5 and ends_at > $4`,
    [s.tenantId, prod.id, r1.id, new Date(startsMs).toISOString(), new Date(startsMs + 1800000).toISOString()]);
  assert.equal(nc.rows[0].c, 1, 'المؤكد على المسرب لا يتجاوز السعة أبدًا');
});
