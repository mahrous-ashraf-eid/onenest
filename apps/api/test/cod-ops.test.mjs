import{fixtureDatabaseDir}from'./fixture-database.mjs';
// تدفق الأوردر الرسمي: أسعار محسوبة على الخادم، مخزون، تأكيد صريح، ملخص متقادم، صلاحيات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

process.env.PG_PORT = '5547';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const mk = async (s, pid, qty = 2) => {
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: pid, qty, customerName: 'أحمد', phone: '01012345678', governorate: 'الغربية', addressDetails: 'شارع الجيش' }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint }, s.token)).json();
  assert.equal(c.order.status, 'confirmed');
  return o.order;
};
const stockOf = async (s, pid) => (await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json()).products.find((p) => p.id === pid).stock;
const st = (s, id, body) => post(`/api/tenants/${s.tenantId}/orders/${id}/status`, body, s.token);

test('مرتجع: السبب إلزامي، يرجّع المخزون إلا التالف، ونهائي', async () => {
  const s = await signup('ret@x.com');
  const p = (await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت', price: 100, stock: 10 }, s.token)).json()).product;
  const o = await mk(s, p.id);
  assert.equal(await stockOf(s, p.id), 8);
  assert.equal((await st(s, o.id, { status: 'returned', reason: 'refused' })).status, 409, 'مرتجع قبل الشحن مرفوض');
  assert.equal((await st(s, o.id, { status: 'shipped' })).status, 200);
  assert.equal((await st(s, o.id, { status: 'returned' })).status, 400, 'بدون سبب');
  assert.equal((await st(s, o.id, { status: 'returned', reason: 'x' })).status, 400);
  const r = await (await st(s, o.id, { status: 'returned', reason: 'refused' })).json();
  assert.equal(r.order.status, 'returned'); assert.equal(r.order.restocked, true);
  assert.equal(await stockOf(s, p.id), 10, 'رجع للمخزون');
  assert.equal((await st(s, o.id, { status: 'delivered' })).status, 409, 'المرتجع نهائي');
  const o2 = await mk(s, p.id, 1);
  await st(s, o2.id, { status: 'shipped' }); await st(s, o2.id, { status: 'delivered' });
  const r2 = await (await st(s, o2.id, { status: 'returned', reason: 'damaged' })).json();
  assert.equal(r2.order.restocked, false, 'التالف لا يرجع للمخزون افتراضيًا');
  assert.equal(await stockOf(s, p.id), 9);
});

test('تكلفة المنتج وتقرير الربح والكاش عند الكوريير', async () => {
  const s = await signup('cod@x.com');
  const p = (await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'شنطة', price: 200, stock: 20 }, s.token)).json()).product;
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.id}`, { cost: -1 }, s.token)).status, 400);
  const u = await (await post(`/api/tenants/${s.tenantId}/products/${p.id}`, { cost: 120 }, s.token)).json();
  assert.equal(u.product?.cost ?? u.cost, 120);
  const a = await mk(s, p.id, 1), b = await mk(s, p.id, 1), c = await mk(s, p.id, 1);
  await st(s, a.id, { status: 'shipped' }); await st(s, a.id, { status: 'delivered' });
  await st(s, b.id, { status: 'shipped' }); await st(s, b.id, { status: 'returned', reason: 'damaged' });
  const sh = await (await post(`/api/tenants/${s.tenantId}/orders/${c.id}/shipping`, { carrier: 'Bosta', trackingNo: 'T123', attempts: 1 }, s.token)).json();
  assert.equal(sh.order.carrier, 'Bosta');
  await st(s, c.id, { status: 'shipped' });
  const rep = await (await get(`/api/tenants/${s.tenantId}/cod-report?days=30`, s.token)).json();
  assert.equal(rep.estimate, true);
  assert.equal(rep.deliveredCount, 1); assert.equal(rep.returnedCount, 1); assert.equal(rep.returnRate, 50);
  assert.equal(rep.deliveredCost, 120); assert.equal(rep.returnedLossCost, 120);
  assert.equal(rep.deliveredRevenue - 120 - 120, rep.estimatedNetProfit);
  assert.equal(rep.withCourierCount, 1);
  assert.equal(rep.cashByCourier[0].carrier, 'Bosta');
  assert.equal((await get(`/api/tenants/${s.tenantId}/cod-report?days=0`, s.token)).status, 400);
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${a.id}/shipping`, { attempts: 99 }, s.token)).status, 400);
});
