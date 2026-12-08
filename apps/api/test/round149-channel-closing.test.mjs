import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 149: توجيه تأكيد المتسوق الصريح إلى مسار الأوردر القائم (محاكاة محوّل قناة).
// يثبت: التجميع مقترحات لا تُنشئ أوردرًا؛ التصحيح الأحدث يغلب والمنفيّ يُمسح؛
// ادعاء الدفع يوقف التوجيه؛ تأكيد صريح بعد اكتمال الحقول ينشئ أوردر «ملخص» عبر
// بوابات القناة حرفيًا (تسعير لحظي لا لقطة المسودة)؛ تأكيد ثانٍ أحدث يمرّر بصمة
// الشروط؛ نفس العبارة لا تؤكد مرتين؛ الإعادة idempotent؛ الإصدار الداخلي 104 لا
// يسكّ سياقًا لمستأجر آخر ولا يغني قناة عن مفتاحها.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5555';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.RATE_LIMIT_MAX = '1000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(new Repo(pools));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

let ev = 0;
async function scene(email) {
  const s = await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json();
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت قطني', price: 350, stock: 5 }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'بنطلون جينز', price: 500, stock: 5 }, s.token);
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ويبهوك', simulation: true }, s.token)).json();
  const endpoint = `/api/channels/${ch.channel.id}/inbound`;
  const headers = { 'x-channel-key': ch.secret };
  const pid = prod.product?.id || prod.id;
  // 106: قناة المحاكاة لا مدخل خارجي لها — رسائلها التركيبية عبر الباب المحلي الموسوم بجلسة التاجر
  const simIn = `/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`;
  const turn = (body, sender = 'wa_1') => post(simIn, { customerName: 'عميل', body, eventId: 'r149-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_1', sender }, s.token);
  const convId = async () => (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json()).conversations[0].id;
  const assist = async (cid) => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-assist`, {}, s.token)).json();
  const orderCount = async () => Number((await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [s.tenantId])).rows[0].n);
  return { s, ch, endpoint, headers, pid, turn, convId, assist, orderCount };
}

test('الحلقة الكاملة: مقترحات ← تأكيد صريح ← أوردر ملخص بتسعير لحظي ← تأكيد شروط أحدث', async () => {
  const { s, pid, turn, convId, assist, orderCount } = await scene(`r149a-${Math.random()}@x.com`);

  await turn('عايز تيشيرت قطني ×2');
  const cid = await convId();
  const a1 = await assist(cid);
  assert.equal(a1.quote.missingFields.length, 5, 'ثلاثة حقول ناقصة في البداية');
  assert.equal(await orderCount(), 0, 'مسودة لا تُنشئ أوردرًا');

  // تأكيد مبكر قبل اكتمال الحقول: لا توجيه
  await turn('تمام أكد');
  const aEarly = await assist(cid);
  assert.equal(aEarly.closing?.stage, undefined, 'لا مرحلة إغلاق وحقول ناقصة');
  assert.equal(await orderCount(), 0, 'تأكيد بلا حقول مكتملة لا يُنشئ أوردرًا');

  await turn('رقمي 01055556666');
  await turn('العنوان: شارع التحرير 12، الدقي، الدور الثالث، محافظة القاهرة');
  await turn('تمام أكد الطلب');
  const incomplete=await assist(cid);
  assert.deepEqual([...incomplete.quote.missingFields].sort(),['customer_name','payment_method']);
  assert.equal(await orderCount(),0,'channel display name and default COD cannot fill missing shopper choices');
  await turn('اسمي محمود والدفع كاش عند الاستلام');
  const a2 = await assist(cid);
  assert.equal(a2.quote.missingFields.length, 0, 'اكتملت الحقول من المحادثة');
  assert.equal(a2.closing?.stage, 'awaiting_shopper_confirm', 'بانتظار تأكيد صريح');
  assert.match(a2.suggestion.text, /بانتظار تأكيد العميل الصريح/, 'الملخص المقترح حتمي موسوم');
  assert.equal(await orderCount(), 0, 'اكتمال الحقول ليس تأكيدًا');

  // تصحيح منفيّ: «مش فودافون» لا يثبّت فودافون، والأحدث (كاش) يغلب
  await turn('مش فودافون، الدفع كاش عند الاستلام');
  await assist(cid);
  let q = (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-quotes`, s.token)).json()).quotes[0];
  assert.equal(q.collected.paymentMethod, 'cod', 'المنفيّ مُمسح والتصحيح الأحدث اعتُمد');
  assert.equal(await orderCount(), 0, 'رسالة تصحيح ليست تأكيدًا');

  // تصحيح هاتف: الأحدث يغلب الأول
  await turn('غيّرت رقمي: 01099998888');
  await assist(cid);
  q = (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-quotes`, s.token)).json()).quotes[0];
  assert.equal(q.collected.phone, '01099998888', 'آخر هاتف (تصحيح) هو المعتمد');
  assert.equal(await orderCount(), 0);

  // السعر يتغير قبل التأكيد: الالتزام يُسعّر لحظيًا لا من لقطة المسودة
  await pools.adminPool.query('update products set price = 400 where tenant_id = $1 and id = $2', [s.tenantId, pid]);

  // تأكيد صريح أول ← إنشاء عبر بوابات القناة حرفيًا
  await turn('تمام، أكد الطلب');
  const a3 = await assist(cid);
  assert.equal(a3.closing?.stage, 'order_created', JSON.stringify(a3.closing));
  assert.equal(a3.closing.orderStatus, 'summary', 'ملخص بانتظار تأكيد الشروط — لا التزام ضمني');
  assert.equal(await orderCount(), 1);
  const ord = (await pools.adminPool.query(
    'select unit_price::float8 up, total::float8 t, source_quote_id, shopper_handle, status, phone from orders where tenant_id = $1', [s.tenantId])).rows[0];
  assert.equal(ord.up, 400, 'سعر الالتزام لحظي (400) لا لقطة المسودة (350)');
  assert.equal(ord.t, 400 * 2 + 60, 'الإجمالي = السعر اللحظي×الكمية + شحن القاهرة من جدول الخادم');
  assert.equal(ord.source_quote_id, a3.quote.id, 'نسب المسودة');
  assert.equal(ord.shopper_handle, 'wa_1', 'ربط هوية المتسوق 052');
  assert.equal(ord.phone, '01099998888', 'الهاتف المصحّح وصل الأوردر');
  assert.match(a3.suggestion.text, /محوّل محاكى mock/, 'ملخص الأوردر موسوم محاكاة');

  // إعادة تشغيل المساعد على نفس الرسالة: لا تأكيد شروط من عبارة الإنشاء نفسها
  const a3dup = await assist(cid);
  assert.equal(a3dup.closing?.stage, 'awaiting_terms_confirm', 'نفس العبارة لا تؤكد الشروط');
  assert.equal(a3dup.closing?.duplicate, undefined);
  assert.equal((await pools.adminPool.query("select count(*) n from orders where tenant_id = $1", [s.tenantId])).rows[0].n, '1');

  // ادعاء دفع: يوقف التوجيه ويُسجَّل مقترحًا للتحقق اليدوي
  await turn('خلاص حولتلك الفلوس');
  const aClaim = await assist(cid);
  assert.equal(aClaim.closing?.stage, 'blocked_payment_claim');
  assert.match(aClaim.suggestion.text, /يتحقق التاجر يدويًا/);
  q = (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-quotes`, s.token)).json()).quotes[0];
  assert.equal(q.collected.paymentClaim, true, 'الادعاء مسجل كمقترح');
  assert.equal((await pools.adminPool.query("select status from orders where tenant_id = $1", [s.tenantId])).rows[0].status, 'summary', 'ادعاء الدفع لا يؤكد');

  // 233: intervening payment claim is not silently discarded by later consent.
  // Explicit owner reviews the messages without teaching the shipping address.
  const orderId=(await pools.adminPool.query('select id from orders where tenant_id=$1',[s.tenantId])).rows[0].id;
  const detail=await (await get(`/api/tenants/${s.tenantId}/orders/${orderId}/details`,s.token)).json();
  const d=detail.order,r=detail.messageReview;
  const reviewed=await post(`/api/tenants/${s.tenantId}/orders`,{reviseOrderId:d.id,expectedTermsFingerprint:d.termsFingerprint,productId:d.productId,qty:d.qty,customerName:d.customerName,phone:d.phone,governorate:d.governorate,addressDetails:d.addressDetails,paymentMethod:d.paymentMethod,messageReview:{messageId:r.latestMessageId,seq:r.latestSeq,revision:r.revision}},s.token);
  assert.equal(reviewed.status,201);
  await assist(cid); // re-present after review before a new shopper consent
  // تأكيد شروط صريح أحدث ← يمر ببصمة الشروط وربط المُرسِل
  await turn('تمام، موافق على كل الشروط');
  const firstAfterReview=await assist(cid);assert.equal(firstAfterReview.closing.stage,'awaiting_terms_confirm');
  await turn('تمام، موافق على كل الشروط');
  const a4 = await assist(cid);
  assert.equal(a4.closing?.stage, 'confirmed', JSON.stringify(a4.closing));
  const fin = (await pools.adminPool.query('select status from orders where tenant_id = $1', [s.tenantId])).rows[0].status;
  assert.notEqual(fin, 'summary', 'تجاوز الملخص بعد تأكيد الشروط المربوط بالبصمة');

  // إعادة على نفس رسالة التأكيد: مغلق، لا أثر مضاعف
  const a4dup = await assist(cid);
  assert.equal(a4dup.closing?.stage, 'closed', 'إعادة التشغيل ترى الحالة لا تعيد الفعل');
  assert.equal(await orderCount(), 1, 'أوردر واحد رغم كل الإعادات');
});

test('الالتباس لا يُوجَّه: تردد «بس» يُحجب، ومنتج جديد يفتح مسودته الخاصة بلا أوردر', async () => {
  const { s, turn, convId, assist, orderCount } = await scene(`r149d-${Math.random()}@x.com`);
  await turn('عايز تيشيرت قطني ×2');
  const cid = await convId();
  await assist(cid); // المسودة تُنشأ من تشغيل المساعد لا من رسالة الويبهوك
  await turn('اسمي محمود والدفع كاش عند الاستلام');
  await turn('رقمي 01055556666');
  await turn('العنوان: شارع التحرير 12، الدقي، الدور الثالث، محافظة القاهرة');
  const a = await assist(cid);
  assert.equal(a.closing?.stage, 'awaiting_shopper_confirm');

  // «تمام بس...؟» — تأكيد متردد بسؤال: لا توجيه رغم كلمة التأكيد
  await turn('تمام بس عايز أسأل عن الخامة؟');
  const amb = await assist(cid);
  assert.notEqual(amb.closing?.stage, 'order_created', 'التردد ليس تأكيدًا');
  assert.equal(await orderCount(), 0);

  // منتج آخر في رسالة التأكيد: مسار النية القائم يفتح مسودة جديدة (يُخضع القديمة)
  // ولا يُنشئ أوردرًا — الإغلاق يبقى مربوطًا بمسودة مكتملة واحدة
  await turn('تمام بس ضيف بنطلون جينز كمان');
  const amb2 = await assist(cid);
  assert.equal(await orderCount(), 0, 'لا أوردر من رسالة ملتبسة');
  const qs = (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-quotes`, s.token)).json()).quotes;
  assert.equal(qs[0].productId !== qs[1].productId, true, 'مسودة المنتج الجديد تعلو');
  assert.equal(qs[1].status, 'superseded', 'المسودة القديمة مُخضَعة لا مؤكَّدة');
});

test('الإصدار الداخلي 104: لا سياق لمستأجر آخر، والقناة تبقى خلف مفتاحها للغرباء', async () => {
  const { s, ch, endpoint } = await scene(`r149b-${Math.random()}@x.com`);
  const other = await (await post('/api/signup', { email: `r149c-${Math.random()}@x.com`, password: 'password123', businessName: 'آخر' })).json();
  const bad = await repo.channelInboundInternal(other.tenantId, ch.channel.id, { type: 'message', body: 'x', eventId: 'x1' });
  assert.equal(bad.error, 401, 'مستأجر آخر لا يستطيع سكّ سياق القناة');
  // 106: المدخل الخارجي مغلق لقناة المحاكاة — بلا مفتاح أو بمفتاح مختلق
  const noKey = await post(endpoint, { body: 'مرحبا', eventId: 'nk-1' });
  assert.equal(noKey.status, 401, 'لا مدخل خارجي بلا مفتاح');
  const fakeKey = await post(endpoint, { body: 'مرحبا', eventId: 'nk-2' }, null, { 'x-channel-key': 'whk_fabricated' });
  assert.equal(fakeKey.status, 401, 'قناة المحاكاة لا تقبل نشرًا خارجيًا حتى بمفتاح');
});
