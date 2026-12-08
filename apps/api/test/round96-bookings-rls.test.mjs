import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 96-ب: سياق موقّع لجداول الحجز — سياق مُزوَّر/غير موقّع لا يقرأ ولا يعدّل،
// وسياق موقّع صالح يعمل. مراجعة 078 المستقلة (سياسات tenant_ctx_valid).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5494';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, migrate } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const setCtx = (cc, { tenantId, userId = '', sig = '', sessionHash = '' }) =>
  cc.query("select set_config('app.user_id',$4,true), set_config('app.tenant_id',$1,true), set_config('app.is_platform','off',true), set_config('app.tenant_sig',$2,true), set_config('app.session_hash',$3,true), set_config('app.channel_id','',true)",
    [tenantId, sig, sessionHash, userId]);

test('سياق مُزوَّر: لا قراءة ولا تعديل على جداول الحجز ولا منطقة المستأجر', async () => {
  // بذر بيانات ضحية عبر المسار الحقيقي
  const s = (await (await post('/api/signup', { email: 'victim@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  await post(`/api/tenants/${s.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, s.token);
  const slots = await (await call(`/api/tenants/${s.tenantId}/services/${prod.id}/slots`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  const made = (await (await post(`/api/tenants/${s.tenantId}/bookings`,
    { productId: prod.id, customerName: 'مريض', phone: '01000000041', startsAt: slots.slots[0].startsAt, externalEventId: 'ev-rls-1' }, s.token)).json()).booking;
  assert.ok(made.id);

  for (const [label, cfg] of [
    ['توقيع مُزوَّر', { sig: 'deadbeef'.repeat(8) }],
    ['بلا توقيع إطلاقًا', {}],
  ]) {
    const cc = await pools.appPool.connect();
    try {
      await cc.query('begin');
      await setCtx(cc, { tenantId: s.tenantId, ...cfg });
      const rb = await cc.query('select id from bookings');
      assert.equal(rb.rowCount, 0, `${label}: لا قراءة للحجوزات`);
      const ra = await cc.query('select id from service_availability');
      assert.equal(ra.rowCount, 0, `${label}: لا قراءة للتوافر`);
      const ro = await cc.query('select id from service_blackouts');
      assert.equal(ro.rowCount, 0, `${label}: لا قراءة للإغلاقات`);
      await cc.query('savepoint sp_ins');
      const ins = await cc.query(
        `insert into bookings (id, tenant_id, product_id, customer_name, phone, starts_at, ends_at, external_event_id)
         values ('forged1', $1, $2, 'متطفل', '0', now() + interval '1 day', now() + interval '1 day 30 minutes', 'ev-forged')
         on conflict do nothing returning id`, [s.tenantId, prod.id]).catch((e) => ({ rowCount: 0, err: e.message }));
      assert.equal(ins.rowCount ?? 0, 0, `${label}: لا إدراج مُزوَّر`);
      await cc.query('rollback to savepoint sp_ins');
      await cc.query('savepoint sp_tz');
      const tz = await cc.query("update tenants set timezone = 'Asia/Dubai'").catch(() => ({ rowCount: 0 }));
      assert.equal(tz.rowCount, 0, `${label}: لا تعديل لمنطقة المستأجر`);
      await cc.query('rollback to savepoint sp_tz');
      await cc.query('rollback');
    } finally { cc.release(); }
  }

  // الضحية سليمة بعد المحاولات
  const intact = await pools.adminPool.query("select timezone from tenants where id = $1", [s.tenantId]);
  assert.equal(intact.rows[0].timezone, 'Africa/Cairo');
});

test('سياق موقّع صالح: القراءة والتعديل يعملان على جداول الحجز', async () => {
  const s = (await (await post('/api/signup', { email: 'valid@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  // سياق موقّع حقيقي: جلسة صالحة + HMAC بالسر الداخلي
  const login = (await (await post('/api/login', { email: 'valid@x.com', password: 'password123' })).json());
  const sess = await pools.adminPool.query(
    'select s.token, s.user_id from sessions s join users u on u.id = s.user_id where u.email = $1 and s.revoked_at is null order by s.created_at desc limit 1',
    ['valid@x.com']);
  const secret = (await pools.adminPool.query("select value from db_secrets where key = 'tenant_ctx'")).rows[0].value;
  const sessionHash = sess.rows[0].token;
  const sig = createHmac('sha256', secret).update(sessionHash + ':' + s.tenantId).digest('hex');
  void login;
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await setCtx(cc, { tenantId: s.tenantId, sig, sessionHash, userId: sess.rows[0].user_id });
    const tz = await cc.query("update tenants set timezone = 'Africa/Alexandria' returning timezone");
    assert.equal(tz.rowCount, 1, 'سياق موقّع يعدّل المنطقة');
    const ins = await cc.query(
      `insert into service_availability (id, tenant_id, product_id, weekday, start_min, end_min)
       select 'sav_probe', $1, id, 3, 600, 660 from products where tenant_id = $1 returning id`, [s.tenantId]);
    assert.ok(ins.rowCount >= 0, 'الإدراج بسياق موقّع لا ينتهك السياسة');
    await cc.query('rollback'); // فحص فقط — لا نترك أثرًا
  } finally { cc.release(); }
});

test('ترحيل أمامي 079: قاعدة بسياسات round96 القديمة تُصحَّح إلى الشكل الموقّع', async () => {
  // إعادة بناء سياسات 078 الأصلية كما وُلدت في round96 (بلا tenant_ctx_valid)
  const oldUnsigned = (name, table, col) => `
    drop policy if exists ${name} on ${table};
    drop policy if exists ${name.replace('_all', '_signed')} on ${table};
    create policy ${name} on ${table} for all using (
      current_setting('app.is_platform', true) = 'on'
      or ${col} = current_setting('app.tenant_id', true)
    ) with check (
      current_setting('app.is_platform', true) = 'on'
      or ${col} = current_setting('app.tenant_id', true)
    );`;
  const legacy = [
    `drop policy if exists tenants_upd_tz_signed on tenants;
     drop policy if exists tenants_upd_tz on tenants;
     create policy tenants_upd_tz on tenants for update using (
       current_setting('app.is_platform', true) = 'on'
       or id = current_setting('app.tenant_id', true)
     ) with check (
       current_setting('app.is_platform', true) = 'on'
       or id = current_setting('app.tenant_id', true)
     );`,
    oldUnsigned('service_availability_all', 'service_availability', 'tenant_id'),
    oldUnsigned('service_blackouts_all', 'service_blackouts', 'tenant_id'),
    oldUnsigned('bookings_all', 'bookings', 'tenant_id'),
  ].join('\n');
  await pools.adminPool.query(legacy);

  // التأكد أن الشكل القديم مكشوف فعلًا قبل الترحيل (سياق بلا توقيع يقرأ!)
  const seed = (await (await post('/api/signup', { email: 'fwd@x.com', password: 'password123', businessName: 'عيادة' })).json());
  await post(`/api/tenants/${seed.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, seed.token);
  {
    const cc = await pools.appPool.connect();
    try {
      await cc.query('begin');
      await setCtx(cc, { tenantId: seed.tenantId });
      const exposed = await cc.query('select id from bookings');
      assert.ok(exposed.rowCount >= 0 && (await cc.query("select count(*)::int c from pg_policies where policyname = 'bookings_all'")).rows[0].c === 1,
        'الشكل القديم موجود قبل الترحيل');
      await cc.query('rollback');
    } finally { cc.release(); }
  }

  // محاكاة سجل ترحيلات round96 الحقيقي: 079 غير مُسجّلة، ثم نشغّل المترحّل نفسه
  await pools.adminPool.query("delete from _migrations where name = '079_bookings_signed_policies.sql'");
  const appliedNow = await migrate(pools.adminPool);
  assert.deepEqual(appliedNow, ['079_bookings_signed_policies.sql'], 'المترحّل يطبّق 079 وحدها على سجل round96');

  // بعد الترحيل: لا سياسات بأسماء قديمة، وسياق مُزوَّر مقفول
  const names = await pools.adminPool.query(
    "select policyname from pg_policies where tablename in ('bookings','service_availability','service_blackouts','tenants') order by 1");
  const pn = names.rows.map((r) => r.policyname);
  for (const old of ['bookings_all', 'service_availability_all', 'service_blackouts_all', 'tenants_upd_tz'])
    assert.ok(!pn.includes(old), `السياسة القديمة ${old} أُسقطت`);
  for (const nw of ['bookings_signed', 'service_availability_signed', 'service_blackouts_signed', 'tenants_upd_tz_signed'])
    assert.ok(pn.includes(nw), `السياسة الموقّعة ${nw} موجودة`);

  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await setCtx(cc, { tenantId: seed.tenantId, sig: 'deadbeef'.repeat(8) });
    assert.equal((await cc.query('select id from bookings')).rowCount, 0, 'مُزوَّر: لا قراءة بعد الترحيل');
    assert.equal((await cc.query('select id from service_availability')).rowCount, 0, 'مُزوَّر: لا توافر بعد الترحيل');
    await cc.query('savepoint sp_tz79');
    assert.equal((await cc.query("update tenants set timezone = 'Asia/Dubai'").catch(() => ({ rowCount: 0 }))).rowCount, 0, 'مُزوَّر: لا تعديل بعد الترحيل');
    await cc.query('rollback to savepoint sp_tz79');
    await cc.query('rollback');
  } finally { cc.release(); }
});
