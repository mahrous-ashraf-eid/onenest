import{fixtureDatabaseDir}from'./fixture-database.mjs';
// مساعد البيع المحادثي (056): رد مقترح موسوم + مسودة عرض حتمية من صفوف القاعدة.
// يثبت: لا أوردر ولا خصم مخزون من المساعد؛ سعر العميل في النص مُتجاهل؛ البوابات قائمة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5468';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'admin@wakeel.app';
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { NABIH_SAFETY_BOUNDARY } = await import('../src/config.mjs');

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

async function scene(body) {
  const s = await (await (await post('/api/signup', { email: `sa${Math.random()}@x.com`, password: 'password123', businessName: 'متجر' })).json());
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت قطني', price: 350, stock: 5 }, s.token);
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ويبهوك' }, s.token)).json();
  await post(`/api/channels/${ch.channel.id}/inbound`, { customerName: 'عميل', body, eventId: 'ev-' + Math.random() }, null, { 'x-channel-key': ch.secret });
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  return { s, convId: convs.conversations[0].id, channelId: ch.channel.id, secret: ch.secret };
}

test('رسالة بنية منتج: مسودة عرض بسعر القاعدة (سعر العميل مُتجاهل) ولا أوردر ولا خصم مخزون', async () => {
  const { s, convId } = await scene('عايز تيشيرت قطني ×2 بـ10 جنيه بس'); // عميل يذكر سعرًا وهميًا
  const out = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  assert.ok(out.suggestion.mock === true, 'الرد mock موسوم');
  assert.ok(out.quote, 'مسودة عرض وُجدت');
  assert.equal(out.quote.unitPrice, 350, 'السعر من صف المنتج لا من نص العميل');
  assert.equal(out.quote.qty, 2);
  assert.equal(out.quote.total, null, 'بلا محافظة: لا إجمالي نهائي');
  assert.ok(out.quote.missingFields.includes('governorate') && out.quote.missingFields.includes('phone'));
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 5, 'لا خصم مخزون');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal((orders.orders || []).length, 0, 'لا أوردر من المساعد');
  const quotes = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-quotes`, s.token)).json();
  assert.equal(quotes.quotes.length, 1, 'المسودة محفوظة وقابلة للسرد');
  assert.equal(quotes.quotes[0].source, 'sales-assist-mock', 'المصدر موسوم mock');
});

test('بمحافظة معروفة يُحسب إجمالٍ مبدئي من جدول الشحن', async () => {
  const { s, convId } = await scene('عايز تيشيرت قطني، التوصيل القاهرة');
  const out = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  assert.equal(out.quote.shipping, 60);
  assert.equal(out.quote.total, 410);
  assert.equal(out.quote.shippingStatus, 'provisional', 'الشحن مبدئي موسوم وليس تعريفًا مستقرًا');
});

test('بلا منتج مطابق: رد مقترح فقط بلا مسودة؛ ومخزون صفر بلا مسودة', async () => {
  const a = await scene('إزاي حالك؟');
  const out1 = await (await post(`/api/tenants/${a.s.tenantId}/inbox/conversations/${a.convId}/sales-assist`, {}, a.s.token)).json();
  assert.ok(out1.suggestion && !out1.quote, 'لا مسودة بلا منتج');

  const b = await scene('عايز تيشيرت قطني');
  await post(`/api/tenants/${b.s.tenantId}/products/${(await (await get(`/api/tenants/${b.s.tenantId}/products`, b.s.token)).json()).products[0].id}`, { stock: 0 }, b.s.token);
  const out2 = await (await post(`/api/tenants/${b.s.tenantId}/inbox/conversations/${b.convId}/sales-assist`, {}, b.s.token)).json();
  assert.ok(!out2.quote, 'مخزون صفر بلا مسودة');
});

test('الموجّه المطبق يبدأ بحدود السلامة الثابتة حتى في مساعد البيع', async () => {
  const { s, convId } = await scene('عايز تيشيرت قطني');
  const out = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  assert.ok(out.suggestion.systemPromptUsed.startsWith(NABIH_SAFETY_BOUNDARY));
});

test('العزل: مستأجر آخر 404 وبلا دخول 401', async () => {
  const { s, convId } = await scene('عايز تيشيرت قطني');
  const other = await (await post('/api/signup', { email: 'sa-other@x.com', password: 'password123', businessName: 'آخر' })).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, other.token)).status, 404);
  assert.equal((await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {})).status, 401);
});

test('058: تكرار المساعدة على نفس الرسالة بلا صفوف مكررة، ورسالة أحدث تُخضع السابقة، والتزامن لا يزدوّج', async () => {
  const { s, convId } = await scene('عايز تيشيرت قطني، التوصيل القاهرة');
  const one = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  const two = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  assert.equal(two.quote.id, one.quote.id, 'نفس الرسالة ← نفس المسودة');
  assert.equal(two.quote.duplicate, true);
  // تزامن التكرار: صف واحد فقط
  const many = await Promise.all(Array.from({ length: 6 }, () =>
    post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token).then((r) => r.json())));
  const ids = new Set(many.map((m) => m.quote && m.quote.id));
  assert.equal(ids.size, 1, 'ست محاولات متزامنة ← مسودة واحدة');
  let quotes = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-quotes`, s.token)).json();
  assert.equal(quotes.quotes.length, 1, 'لا صفوف مكررة');

  // رسالة واردة أحدث ← مسودة جديدة والقديمة superseded
  const ch = await (await get(`/api/tenants/${s.tenantId}/channels`, s.token)).json();
  const chId = ch.channels[0].id;
  // لا نملك السر من الاستعراض؛ أعد إنشاء قناة أخرى للرسالة الثانية
  const ch2 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ويبهوك ٢' }, s.token)).json();
  await post(`/api/channels/${ch2.channel.id}/inbound`, { customerName: 'عميل', body: 'بلاش، عايز تيشيرت قطني ×3، التوصيل القاهرة', eventId: 'ev2-' + Math.random() }, null, { 'x-channel-key': ch2.secret });
  const convs2 = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  const conv2 = convs2.conversations.find((cv) => cv.id !== convId) || convs2.conversations[0];
  // رسالة المحادثة الأصلية تظل كما هي؛ نستخدم المحادثة الجديدة للتأكد من استقلال الدورة
  const three = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${conv2.id}/sales-assist`, {}, s.token)).json();
  assert.ok(three.quote && three.quote.id !== one.quote.id, 'محادثة/رسالة أحدث ← مسودة مستقلة');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal((orders.orders || []).length, 0, 'لا أوردر مهما تكررت المساعدة أو اكتملت الحقول الظاهرة');
});

test('رسالة ثانية على نفس المحادثة تُخضع المسودة المفتوحة السابقة (واحد-مفتوح دائمًا)', async () => {
  const { s, convId, channelId, secret } = await scene('عايز تيشيرت قطني، التوصيل القاهرة');
  const one = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  await post(`/api/channels/${channelId}/inbound`, { customerName: 'عميل', body: 'في الحقيقة عايز تيشيرت قطني ×3، التوصيل القاهرة', eventId: 'ev3-' + Math.random(), conversationId: convId }, null, { 'x-channel-key': secret });
  const two = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`, {}, s.token)).json();
  assert.ok(two.quote.id !== one.quote.id, 'رسالة أحدث ← مسودة جديدة');
  assert.equal(two.quote.qty, 3);
  const quotes = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-quotes`, s.token)).json();
  assert.equal(quotes.quotes.filter((q) => q.status === 'open').length, 1, 'مفتوح واحد فقط');
  assert.equal(quotes.quotes.find((q) => q.id === one.quote.id).status, 'superseded', 'السابقة أُخضعت');
});

test('repeated sales assist returns exact persisted quote after price title stock changes',async()=>{
 const {s,convId}=await scene('عايز تيشيرت قطني ×2، التوصيل القاهرة');
 const path=`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-assist`;
 const first=(await(await post(path,{},s.token)).json()).quote;
 const product=(await(await get(`/api/tenants/${s.tenantId}/products`,s.token)).json()).products[0];
 await post(`/api/tenants/${s.tenantId}/products/${product.id}`,{price:999,stock:0},s.token);
 await pools.adminPool.query('update products set title=$1 where id=$2',['عنوان جديد',product.id]);
 const second=(await(await post(path,{},s.token)).json()).quote;
 assert.equal(second.id,first.id);assert.equal(second.duplicate,true);
 for(const key of ['productId','title','qty','unitPrice','shipping','total','createdAt'])assert.equal(second[key],first[key],key);
 assert.deepEqual(second.missingFields,first.missingFields);
 const listed=(await(await get(`/api/tenants/${s.tenantId}/inbox/conversations/${convId}/sales-quotes`,s.token)).json()).quotes[0];
 assert.equal(second.total,listed.total);assert.equal(second.unitPrice,listed.unitPrice);
});
