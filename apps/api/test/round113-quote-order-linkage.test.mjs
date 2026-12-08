import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 113: النسب العكسي — بعد موافقة المتسوق وحدث الأوردر عبر القناة (بمرجع المسودة)،
// تظهر الصلة في سطحَي القراءة: قائمة مسودات المحادثة وحالة التحضير المحلي. لا تفويض
// للمسودة: الأوردر يمر ببوابات القناة كاملة (059)، والصلة عرض تتبع فقط.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5514';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, n = 0;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `link${++n}@x.test`, password: 'test-only-password', businessName: 'Local' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const prod = await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  return { s, user, prod, ch, ctx, quote: assist.quote, inbound };
}

const orderEvent = (quote, eventId, over = {}) => ({
  type: 'order', productId: quote.productId, qty: quote.qty, customerName: 'عميل محاكاة',
  phone: '01012345678', governorate: 'القاهرة', addressDetails: '١٢ شارع التحرير، الدقي، الجيزة',
  paymentMethod: 'cod', quoteId: quote.id, eventId, sender: '201012345678', ...over,
});

test('حدث أوردر بمرجع المسودة يُنسب إليها ويظهر في قائمة المسودات', async () => {
  const { user, ch, ctx, quote, inbound, s } = await scene();
  const out = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n), ctx);
  assert.ok(out.order, JSON.stringify(out));
  assert.equal(out.order.sourceQuoteId, quote.id, 'النسب مسجل على الأوردر');
  const list = await repo.listSalesQuotes(user, s.tenantId, inbound.conversationId);
  const q = list.quotes.find((x) => x.id === quote.id);
  assert.ok(q.order, 'المسودة تعرض الأوردر المرتبط');
  assert.equal(q.order.id, out.order.id);
  assert.equal(q.order.status, 'summary');
  assert.equal(q.order.total, out.order.total);
});

test('حالة التحضير المحلي تعرض الأوردر المرتبط بعد التحويل', async () => {
  const { user, ch, ctx, quote, inbound, s } = await scene();
  const prep = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {});
  assert.ok(prep.operation, JSON.stringify(prep));
  const before = await repo.localSalesStatus(user, s.tenantId, inbound.conversationId);
  const op0 = before.operations.find((o) => o.quoteId === quote.id);
  assert.equal(op0.orderId, null, 'قبل التحويل لا أوردر مرتبط');
  const out = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n), ctx);
  assert.ok(out.order, JSON.stringify(out));
  const after0 = await repo.localSalesStatus(user, s.tenantId, inbound.conversationId);
  const op1 = after0.operations.find((o) => o.quoteId === quote.id);
  assert.equal(op1.orderId, out.order.id, 'العملية تعرض الأوردر المرتبط');
  assert.equal(op1.orderStatus, 'summary');
});

test('إعادة تسليم حدث الأوردر نفسه: duplicate بلا أوردر ثانٍ والصلة تبقى', async () => {
  const { user, ch, ctx, quote, inbound, s } = await scene();
  const first = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n), ctx);
  assert.ok(first.order, JSON.stringify(first));
  const again = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n), ctx);
  assert.equal(again.duplicate, true, JSON.stringify(again));
  const cnt = (await pools.adminPool.query('select count(*)::int c from orders where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(cnt, 1, 'أوردر واحد رغم إعادة التسليم');
  const list = await repo.listSalesQuotes(user, s.tenantId, inbound.conversationId);
  assert.equal(list.quotes.find((x) => x.id === quote.id).order.id, first.order.id);
});

test('مرجع لا يطابق تفاصيل المسودة: 409 بلا أوردر ولا صلة', async () => {
  const { user, ch, ctx, quote, inbound, s } = await scene();
  const bad = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n, { qty: quote.qty + 1 }), ctx);
  assert.equal(bad.error, 409, JSON.stringify(bad));
  const cnt = (await pools.adminPool.query('select count(*)::int c from orders where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(cnt, 0);
  const list = await repo.listSalesQuotes(user, s.tenantId, inbound.conversationId);
  assert.equal(list.quotes.find((x) => x.id === quote.id).order, null, 'لا صلة بعد الرفض');
});

test('المسار HTTP: 401 بلا جلسة، وقائمة المسودات تحمل الصلة بعد التحويل', async () => {
  const { ch, ctx, quote, inbound, s } = await scene();
  const conv = inbound.conversationId;
  const noAuth = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/sales-quotes`);
  assert.equal(noAuth.status, 401);
  const ord = await repo.channelInbound(ch.channel.id, orderEvent(quote, 'ord-ev-' + n), ctx);
  assert.ok(ord.order, JSON.stringify(ord));
  const ok = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/sales-quotes`, { headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  const q = body.quotes.find((x) => x.id === quote.id);
  assert.equal(q.order && q.order.id, ord.order.id);
});
