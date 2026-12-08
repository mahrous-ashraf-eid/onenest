import{fixtureDatabaseDir}from'./fixture-database.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT = '5449';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());
before(async () => { pools = await bootDb({ fresh: true, owner: true }); server = createApp(new Repo(pools), { rateLimitMax: 1000, storeOrderLimit: 1000 }); await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });
const send = (method, path, body, token) => call(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const order = (slug, o = {}) => send('POST', `/api/store/${slug}/orders`, { productId: o.productId, qty: 1, customerName: 'منى', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9 المعادي', ...o });
test('storefront: default off, public catalog without stock/ids of tenant, validated COD summary orders, limits, honeypot, blocklist', async () => {
  const o = await signup('sf-own@x.com'), other = await signup('sf-other@x.com'), nob = await signup('sf-nob@x.com');
  const root = `/api/tenants/${o.tenantId}`;
  assert.equal((await send('POST', `${root}/members`, { email: 'sf-nob@x.com', sections: ['orders'] }, o.token)).status, 201);
  const p1 = await (await send('POST', `${root}/products`, { title: 'هودي', price: 650, stock: 5 }, o.token)).json();
  const p2 = await (await send('POST', `${root}/products`, { title: 'تيشيرت', price: 320, stock: 0 }, o.token)).json();
  const pid = p1.id || p1.product?.id, pid2 = p2.id || p2.product?.id; assert.ok(pid && pid2);
  // default off
  assert.equal((await get('/api/store/my-shop')).status, 404);
  assert.equal((await send('GET', `${root}/store`, undefined, nob.token)).status, 403);
  assert.equal((await send('PUT', `${root}/store`, { slug: 'my-shop', enabled: true }, nob.token)).status, 403);
  for (const bad of [{ slug: 'A', enabled: true }, { slug: 'my shop', enabled: true }, { slug: 'my-shop', enabled: 'yes' }, { slug: '../x', enabled: true }]) assert.equal((await send('PUT', `${root}/store`, bad, o.token)).status, 400);
  assert.equal((await send('PUT', `${root}/store`, { slug: 'my-shop', enabled: true, title: 'مُريح' }, o.token)).status, 200);
  assert.equal((await send('PUT', `${root}/store`, { slug: 'my-shop', enabled: true }, other.token)).status === 200 ? 'x' : 'ok', 'ok'); // other tenant cannot touch ours; its own call below
  assert.equal((await send('PUT', `${root.replace(o.tenantId, other.tenantId)}/store`, { slug: 'my-shop', enabled: true }, other.token)).status, 409); // slug taken
  // public catalog
  const cat = await (await get('/api/store/my-shop')).json();
  assert.equal(cat.title, 'مُريح'); assert.equal(cat.products.length, 2); assert.equal(cat.demo, true);
  const hood = cat.products.find((x) => x.title === 'هودي'); assert.equal(hood.available, true); assert.ok(!('stock' in hood)); assert.ok(!JSON.stringify(cat).includes(o.tenantId));
  assert.equal(cat.products.find((x) => x.title === 'تيشيرت').available, false);
  assert.ok(cat.governorates.length > 3);
  const page = await get('/s/my-shop'); assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  // validation
  for (const bad of [{ qty: 0 }, { qty: 11 }, { qty: 1.5 }, { customerName: '' }, { phone: '123' }, { governorate: 'نيويورك' }, { addressDetails: '' }, { productId: 'x/y' }, { customerName: 'a\u0000' }])
    assert.ok([400].includes((await order('my-shop', { productId: pid, ...bad })).status), JSON.stringify(bad));
  assert.equal((await order('my-shop', { productId: 'prd_nonexistent' })).status === 200, false);
  assert.equal((await order('nope-shop', { productId: pid })).status, 404);
  // good order lands as a summary, stock untouched
  const ok1 = await order('my-shop', { productId: pid }); assert.equal(ok1.status, 200); assert.equal((await ok1.json()).status, 'received');
  const dup = await order('my-shop', { productId: pid }); assert.equal(dup.status, 200); assert.equal((await dup.json()).duplicate, true);
  const orders = (await (await get(`${root}/orders`, o.token)).json()).orders; assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'summary'); assert.equal(orders[0].phone, '01012345678');
  const prods = await (await get(`${root}/products`, o.token)).json(); assert.equal((prods.products || prods).find((x) => x.title === 'هودي').stock, 5);
  // out-of-stock product cannot be ordered
  assert.notEqual((await order('my-shop', { productId: pid2, phone: '01022222222' })).status, 200);
  // honeypot: silent success, no order
  const hp = await order('my-shop', { productId: pid, phone: '01033333333', website: 'http://spam' }); assert.equal(hp.status, 200);
  assert.equal((await (await get(`${root}/orders`, o.token)).json()).orders.length, 1);
  // blocklist
  assert.equal((await send('POST', `${root}/store/blocked`, { phone: '01044444444' }, o.token)).status, 200);
  assert.equal((await send('POST', `${root}/store/blocked`, { phone: 'abc' }, o.token)).status, 400);
  assert.equal((await send('POST', `${root}/store/blocked`, { phone: '01055555555' }, nob.token)).status, 403);
  assert.equal((await order('my-shop', { productId: pid, phone: '01044444444' })).status, 200);
  assert.equal((await (await get(`${root}/orders`, o.token)).json()).orders.length, 1);
  assert.equal((await send('DELETE', `${root}/store/blocked/01044444444`, undefined, o.token)).status, 200);
  // switch off => 404 again
  assert.equal((await send('PUT', `${root}/store`, { slug: 'my-shop', enabled: false }, o.token)).status, 200);
  assert.equal((await get('/api/store/my-shop')).status, 404);
  assert.equal((await order('my-shop', { productId: pid, phone: '01066666666' })).status, 404);
});
test('storefront: per-IP order limit returns 429', async () => {
  const o = await signup('sf2-own@x.com'); const root = `/api/tenants/${o.tenantId}`;
  const p = await (await send('POST', `${root}/products`, { title: 'س', price: 10, stock: 50 }, o.token)).json();
  assert.equal((await send('PUT', `${root}/store`, { slug: 'lim-shop', enabled: true }, o.token)).status, 200);
  const srv2 = createApp(new Repo(pools), { rateLimitMax: 1000 }); await new Promise((r) => srv2.listen(0, r)); const b2 = `http://127.0.0.1:${srv2.address().port}`;
  const codes = []; for (let i = 0; i < 7; i++) codes.push((await fetch(`${b2}/api/store/lim-shop/orders`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify({ productId: p.id || p.product?.id, qty: 1, customerName: 'م', phone: `0105000000${i}`, governorate: 'القاهرة', addressDetails: 'عنوان' }) })).status);
  srv2.closeAllConnections?.(); srv2.close();
  assert.ok(codes.includes(429), codes.join(','));
});
