import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 99: سجل موارد الخدمة — CRUD أساسي + RLS موقّع منذ الإنشاء + FK الحجز للمورد.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5495';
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

test('موارد الخدمة: إضافة وسرد وتعطيل، مع رفض البضائع والأسماء الفارغة', async () => {
  const s = (await (await post('/api/signup', { email: 'res@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const svc = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  const goods = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'مشروب', price: 50, stock: 10 }, s.token)).json()).product;

  // اسم فارغ مرفوض
  assert.equal((await post(`/api/tenants/${s.tenantId}/services/${svc.id}/resources`, { name: '  ' }, s.token)).status, 400);
  // منتج بضائع مرفوض
  assert.equal((await post(`/api/tenants/${s.tenantId}/services/${goods.id}/resources`, { name: 'دكتور' }, s.token)).status, 404);

  const r1 = (await (await post(`/api/tenants/${s.tenantId}/services/${svc.id}/resources`, { name: 'د. أحمد' }, s.token)).json()).resource;
  const r2 = (await (await post(`/api/tenants/${s.tenantId}/services/${svc.id}/resources`, { name: 'د. سارة' }, s.token)).json()).resource;
  assert.ok(r1.id && r1.active === true);

  const list = (await (await get(`/api/tenants/${s.tenantId}/services/${svc.id}/resources`, s.token)).json()).resources;
  assert.equal(list.length, 2);

  const off = (await (await post(`/api/tenants/${s.tenantId}/services/resources/${r2.id}`, { active: false }, s.token)).json()).resource;
  assert.equal(off.active, false);
  assert.equal((await post(`/api/tenants/${s.tenantId}/services/resources/srs_missing`, { active: false }, s.token)).status, 404);

  // حجز مربوط بمورد يمر عبر FK؛ مورد مستأجر آخر مرفوض
  const other = (await (await post('/api/signup', { email: 'other@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${other.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, other.token);
  const fk = await pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_fk1', $1, $2, $3, 'مريض', '0', now() + interval '1 day', now() + interval '1 day 30 minutes', 'ev-fk1')`,
    [s.tenantId, svc.id, r1.id]);
  assert.ok(fk.rowCount === 1, 'مورد نفس المستأجر مقبول');
  await assert.rejects(pools.adminPool.query(
    `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id)
     values ('bk_fk2', $1, $2, $3, 'متطفل', '0', now() + interval '2 day', now() + interval '2 day 30 minutes', 'ev-fk2')`,
    [other.tenantId, other.tenantId, r1.id]), /violates foreign key| bookings_resource_fk/, 'مورد مستأجر آخر مرفوض');
});

test('موارد الخدمة: سياق مُزوَّر لا يقرأ ولا يكتب (RLS موقّع)', async () => {
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await cc.query("select set_config('app.user_id','',true), set_config('app.tenant_id','whatever',true), set_config('app.is_platform','off',true), set_config('app.tenant_sig','deadbeef',true), set_config('app.session_hash','',true), set_config('app.channel_id','',true)");
    assert.equal((await cc.query('select id from service_resources')).rowCount, 0, 'مُزوَّر: لا قراءة');
    await cc.query('savepoint sp_srs');
    const ins = await cc.query(
      `insert into service_resources (id, tenant_id, product_id, name) values ('srs_forged','x','y','م')
       on conflict do nothing returning id`).catch(() => ({ rowCount: 0 }));
    assert.equal(ins.rowCount ?? 0, 0, 'مُزوَّر: لا إدراج');
    await cc.query('rollback to savepoint sp_srs');
    await cc.query('rollback');
  } finally { cc.release(); }
});
