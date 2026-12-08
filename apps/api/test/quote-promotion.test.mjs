import{fixtureDatabaseDir}from'./fixture-database.mjs';
// ترقية المسودة ← أوردر (059): quoteId نسب تتبع فقط، لا تفويض.
// يثبت: مرجع غير متسق (محادثة/منتج/كمية/مستأجر آخر) 409 بلا أوردر؛ مسودة «مكتملة
// الحقول» لا تنشئ أوردرًا بنفسها ولا تغني عن بوابات العنوان/الهاتف/المخزون/السعر؛
// الإجمالي من القاعدة دائمًا؛ إعادة الحدث idempotent بلا أوردر ثانٍ.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5474';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function scene(email) {
  const s = await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json();
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت قطني', price: 350, stock: 5 }, s.token)).json();
  const prod2 = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'بنطلون جينز', price: 500, stock: 5 }, s.token)).json();
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ويبهوك' }, s.token)).json();
  const endpoint = `/api/channels/${ch.channel.id}/inbound`;
  const headers = { 'x-channel-key': ch.secret };
  // محادثة مثبتة بمشارك خارجي + مسودة عرض من مساعد البيع
  await post(endpoint, { customerName: 'عميل', body: 'عايز تيشيرت قطني ×2', eventId: 'q-' + Math.random(), externalParticipant: 'wa_1', sender: 'wa_1' }, null, headers);
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  const convId = convs.conversations[0].id;
  const assist = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  const pid = prod.product?.id || prod.id;
  const pid2 = prod2.product?.id || prod2.id;
  const ord = (over) => post(endpoint, {
    type: 'order', productId: pid, qty: assist.quote.qty, customerName: 'عميل', phone: '01055556666',
    governorate: 'القاهرة', addressDetails: 'شارع التحرير 12، الدقي، الدور الثالث',
    conversationId: convId, sender: 'wa_1', quoteId: assist.quote.id, eventId: 'po-' + Math.random(), ...over,
  }, null, headers);
  return { s, ch, convId, quote: assist.quote, pid, pid2, endpoint, headers, ord };
}

test('ترقية سعيدة: أوردر قناة بمرجع مسودة مطابق ينجح ويُنسب إليها، والإجمالي من القاعدة', async () => {
  const { s, quote, convId, ord } = await scene(`qp1-${Math.random()}@x.com`);
  const r = await ord();
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json().catch(() => ({}))));
  const out = await r.json();
  assert.equal(out.order.sourceQuoteId, quote.id, 'الأوردر منسوب للمسودة');
  assert.equal(out.order.sourceConversationId, convId);
  assert.equal(out.order.unitPrice, 350, 'السعر من الكتالوج لا من نص العميل');
  assert.equal(out.order.total, 350 * quote.qty + 60, 'الإجمالي = الكتالوج×الكمية + شحن القاهرة');
  assert.equal(out.order.status, 'summary', 'ملخص بانتظار البوابات اللاحقة — لا تأكيد ضمني من المسودة');
  const row = await pools.adminPool.query('select source_quote_id, shopper_handle from orders where id = $1', [out.order.id]);
  assert.equal(row.rows[0].source_quote_id, quote.id, 'النسب مخزون في القاعدة');
  assert.equal(row.rows[0].shopper_handle, 'wa_1', 'ربط الهوية 052 قائم في مسار الترقية');
});

test('إعادة تسليم حدث الترقية نفسه: duplicate بلا أوردر ثانٍ ولا ازدواج نسب', async () => {
  const { s, quote, ord } = await scene(`qp2-${Math.random()}@x.com`);
  const ev = 'po-replay-1';
  const first = await (await ord({ eventId: ev })).json();
  const rep = await (await ord({ eventId: ev })).json();
  assert.equal(rep.duplicate, true);
  assert.equal(rep.conversationId, first.conversationId);
  const n = await pools.adminPool.query('select count(*) n from orders where source_quote_id = $1', [quote.id]);
  assert.equal(n.rows[0].n, '1', 'أوردر واحد منسوب رغم الإعادة');
});

test('مرجع مسودة من محادثة أخرى: 409 بلا أوردر', async () => {
  const { s, quote, endpoint, headers, pid, convId } = await scene(`qp3-${Math.random()}@x.com`);
  // محادثة ثانية بمشارك آخر
  await post(endpoint, { customerName: 'عميلة', body: 'عايزة تيشيرت', eventId: 'q-' + Math.random(), externalParticipant: 'wa_2', sender: 'wa_2' }, null, headers);
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  const conv2 = convs.conversations.find((cv) => cv.id !== convId);
  assert.ok(conv2, 'محادثة ثانية قائمة');
  const r = await post(endpoint, {
    type: 'order', productId: pid, qty: quote.qty, customerName: 'عميلة', phone: '01055556666',
    governorate: 'القاهرة', addressDetails: 'عنوان تفصيلي طويل بما يكفي',
    conversationId: conv2.id, sender: 'wa_2', quoteId: quote.id, eventId: 'po-x1',
  }, null, headers);
  assert.equal(r.status, 409, 'مسودة محادثة أخرى مرفوضة');
  const n = await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [s.tenantId]);
  assert.equal(n.rows[0].n, '0', 'لا أوردر من مرجع غير متسق');
});

test('منتج أو كمية لا يطابقان المسودة: 409 بلا أوردر', async () => {
  const { quote, pid2, ord } = await scene(`qp4-${Math.random()}@x.com`);
  assert.equal((await ord({ qty: quote.qty + 1 })).status, 409, 'كمية مختلفة');
  assert.equal((await ord({ productId: pid2 })).status, 409, 'منتج مختلف');
  assert.equal((await ord({ quoteId: 'sq_nonexistent' })).status, 409, 'مرجع غير موجود — رمز موحد بلا كشف');
});

test('مسودة مكتملة الحقول لا تفوّض شيئًا: لا أوردر من المساعد، والعنوان يبقى إلزاميًا', async () => {
  const { s, quote, convId, ord } = await scene(`qp5-${Math.random()}@x.com`);
  // نص العميل غطى كل الحقول: المساعد قد يعرض missingFields فارغة — عرض heuristic لا دليل
  assert.ok(Array.isArray(quote.missingFields));
  let n = await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [s.tenantId]);
  assert.equal(n.rows[0].n, '0', 'وجود مسودة كاملة الشكل لا ينشئ أوردرًا');
  const noAddr = await ord({ addressDetails: undefined });
  assert.equal(noAddr.status, 400, 'العنوان التفصيلي إلزامي حتى مع مسودة «مكتملة» — 041 مستقلة');
  n = await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [s.tenantId]);
  assert.equal(n.rows[0].n, '0');
});

test('بوابتا المخزون والهاتف مستقلتان عن المسودة في مسار الترقية', async () => {
  const { quote, ord, s } = await scene(`qp6-${Math.random()}@x.com`);
  assert.equal((await ord({ qty: quote.qty })).status, 201);
  // المخزون 5 ولم يُخصم قبل التأكيد، لكن كمية تتجاوز الرصيد تُرفض
  assert.equal((await ord({ qty: 99 })).status, 409, 'مخزون لا يكفي — حتى بلا مرجع مسودة مطابق أصلًا');
  assert.equal((await ord({ phone: '123', quoteId: undefined })).status, 400, 'هاتف غير صالح');
});

test('مرجع مسودة مستأجر آخر: 409 موحد بلا كشف وجود', async () => {
  const a = await scene(`qp7a-${Math.random()}@x.com`);
  const b = await scene(`qp7b-${Math.random()}@x.com`);
  const r = await b.ord({ quoteId: a.quote.id });
  assert.equal(r.status, 409, 'مسودة مستأجر آخر مرفوضة بالرمز الموحد');
  const body = await r.json();
  assert.ok(!JSON.stringify(body).includes(a.quote.id), 'لا يُعاد المرجع في الرد');
  const n = await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [b.s.tenantId]);
  assert.equal(n.rows[0].n, '0');
});

test('quoteId غير سليم الشكل: 400 من طبقة التحقق', async () => {
  const { ord } = await scene(`qp8-${Math.random()}@x.com`);
  assert.equal((await ord({ quoteId: 'x'.repeat(41) })).status, 400, 'أطول من 40');
  assert.equal((await ord({ quoteId: 123 })).status, 400, 'ليس نصًا');
});
