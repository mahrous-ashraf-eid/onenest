import{fixtureDatabaseDir}from'./fixture-database.mjs';
// تدفق الأوردر الرسمي: أسعار محسوبة على الخادم، مخزون، تأكيد صريح، ملخص متقادم، صلاحيات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

process.env.PG_PORT = '5445';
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

test('الملخص محسوب على الخادم: سعر العميل المُرسل يُتجاهل والشحن من جدول الخادم', async () => {
const s = await signup('srv@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت', price: 350, stock: 10 }, s.token)).json();
  // العميل يحاول تمرير سعر وشحن وهميين
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'أحمد', phone: '01012345678', governorate: 'الغربية', price: 1, shipping: 0, total: 2 }, s.token)).json();
  assert.equal(o.order.status, 'summary');
  assert.equal(o.order.unitPrice, 350, 'السعر من قاعدة البيانات لا من العميل');
  assert.equal(o.order.shipping, 70, 'شحن الغربية من جدول الخادم');
  assert.equal(o.order.total, 770);
  assert.equal(o.shippingStatus, 'provisional', 'قيمة الشحن معلنة كمبدئية');
  // محافظة غير مدعومة تُرفض صراحة (لا سعر افتراضي صامت) وهاتف غير صالح يُرفض
  const unkGov = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ب', phone: '01012345678', governorate: 'منطقة غير مدرجة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  assert.ok(String(unkGov.error).includes('غير مدعومة'), 'محافظة مجهولة: رفض صريح بالمدعوم');
  // محافظة فارغة = موجّه اختيار لا «غير مدعومة» (مراجعة 142)
  const emptyGovRes = await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ب', phone: '01012345678', governorate: '', addressDetails: 'عنوان تجريبي' }, s.token);
  assert.equal(emptyGovRes.status, 400, 'محافظة فارغة مرفوضة');
  const emptyGov = await emptyGovRes.json();
  assert.ok(String(emptyGov.error).includes('اختر المحافظة'), 'محافظة فارغة: موجّه اختيار — ' + emptyGov.error);
  assert.ok(!String(emptyGov.error).includes('غير مدعومة'), 'الفارغة لا توصف كغير مدعومة');
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ب', phone: '0100', governorate: 'الغربية', addressDetails: 'عنوان تجريبي' }, s.token)).status, 400, 'هاتف قصير مرفوض');
  // كمية كسرية أو نصية أو ضخمة مرفوضة
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1.5, customerName: 'ب', phone: '01012345678', governorate: 'الغربية', addressDetails: 'عنوان تجريبي' }, s.token)).status, 400, 'كمية كسرية مرفوضة');
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: '2', customerName: 'ب', phone: '01012345678', governorate: 'الغربية', addressDetails: 'عنوان تجريبي' }, s.token)).status, 400, 'كمية نصية مرفوضة');
  // تطبيع الأرقام العربية في الهاتف
  const o3 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ب', phone: '٠١٠١٢٣٤٥٦٧٨', governorate: 'الغربية', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  assert.equal(o3.order.status, 'summary', 'الأرقام العربية تُطبَّع وتُقبل');
});

test('حقول الأوردر التفصيلية (041): تُحفظ وتظهر للمالك، وغير COD مرفوض', async () => {
  const s = await signup('details@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'حقيبة', price: 700, stock: 3 }, s.token)).json();
  const r = await post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'منى', phone: '01098765432', governorate: 'القاهرة', addressDetails: '15 شارع مصدق، الدقي', landmark: 'أمام المخبز', notes: 'الدور الثالث' }, s.token);
  assert.equal(r.status, 201);
  const bad = await post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'منى', phone: '01098765432', governorate: 'القاهرة', paymentMethod: 'card' }, s.token);
  assert.equal(bad.status, 400, 'غير الدفع عند الاستلام مرفوض صراحةً');
  const list = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(list.orders[0].addressDetails, '15 شارع مصدق، الدقي');
  assert.equal(list.orders[0].landmark, 'أمام المخبز');
  assert.equal(list.orders[0].notes, 'الدور الثالث');
  assert.equal(list.orders[0].paymentMethod, 'cod');
});

test('دورة الدفع اليدوي (042): تحويل ينتظر تحقق المالك، verify/reject صاحب الحساب فقط', async () => {
  const s = await signup('pay@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'حذاء', price: 400, stock: 5 }, s.token)).json();
  const mk = (paymentMethod, paymentReference) => post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'أحمد', phone: '01012345678', governorate: 'الجيزة', addressDetails: 'عنوان كامل', paymentMethod, paymentReference }, s.token);
  // فودافون كاش: awaiting_verification والمرجع مسجل كادعاء
  const r1 = await (await mk('vodafone_cash', 'TXN123')).json();
  const list1 = (await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders[0];
  assert.equal(list1.paymentMethod, 'vodafone_cash');
  assert.equal(list1.paymentStatus, 'awaiting_verification', 'تحويل ينتظر تحقق المالك');
  assert.equal(list1.paymentReference, 'TXN123');
  // المالك يتحقق بعد رؤية المبلغ في محفظته
  const v = await post(`/api/tenants/${s.tenantId}/orders/${r1.order.id}/payment`, { action: 'verify' }, s.token);
  assert.equal(v.status, 200);
  assert.equal((await v.json()).order.paymentStatus, 'verified');
  const v2 = await (await post(`/api/tenants/${s.tenantId}/orders/${r1.order.id}/payment`, { action: 'verify' }, s.token)).json();
  assert.equal(v2.already, true, 'إعادة التحقق idempotent');
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${r1.order.id}/payment`, { action: 'reject' }, s.token)).status, 409, 'لا رفض بعد التحقق');
  // إنستاباي مرفوض: لا تحقق بعده
  const r2 = await (await mk('instapay', null)).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${r2.order.id}/payment`, { action: 'reject' }, s.token)).status, 200);
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${r2.order.id}/payment`, { action: 'verify' }, s.token)).status, 409, 'لا تحقق بعد الرفض');
  // COD يظل unpaid ويمكن تعليمه محصّلًا عند الاستلام
  const r3 = await (await mk(undefined, undefined)).json();
  const l3 = (await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders.find((o) => o.id === r3.order.id);
  assert.equal(l3.paymentStatus, 'unpaid');
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${r3.order.id}/payment`, { action: 'verify', reference: 'نقدي عند التسليم' }, s.token)).status, 200);
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${r3.order.id}/payment`, { action: 'wrong' }, s.token)).status, 400);
});

test('لا تأكيد بلا عنوان قابل للشحن: يُستكمل مع التأكيد أو يُرفض (مراجعة 20)', async () => {
  const s = await signup('addr@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كتاب', price: 100, stock: 3 }, s.token)).json();
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'ليلى', phone: '01012345678', governorate: 'القاهرة' }, s.token)).json();
  const c1 = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token);
  assert.equal(c1.status, 409, 'بلا عنوان لا تأكيد');
  assert.equal((await c1.json()).needsAddress, true);
  const c2 = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, addressDetails: '7 شارع رمسيس' }, s.token);
  assert.equal(c2.status, 200, 'العنوان يُستكمل مع التأكيد');
  const list = (await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders[0];
  assert.equal(list.addressDetails, '7 شارع رمسيس');
  assert.equal(list.status, 'confirmed');
});

test('محرف NUL في النصوص الحرة: 400 نظيف لا 500 (مراجعة 20)', async () => {
  const s = await signup('nul@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كوب', price: 50, stock: 3 }, s.token)).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'س', phone: '01012345678', governorate: 'القاهرة', notes: 'a\u0000b' }, s.token)).status, 400, 'ملاحظات المالك بـNUL مرفوضة');
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'a\u0000b', phone: '01012345678', governorate: 'القاهرة' }, s.token)).status, 400, 'اسم عميل بـNUL مرفوض');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders.orders.length, 0, 'لا أوردر من نصوص مرفوضة');
});

test('التأكيد يخصم المخزون ذرّيًا، والتكرار idempotent بلا خصم مضاعف', async () => {
  const s = await signup('conf@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كاب', price: 200, stock: 5 }, s.token)).json();
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'ج', phone: '01012345679', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  const c1 = await (await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token)).json();
  assert.equal(c1.order.status, 'confirmed');
  assert.equal(c1.stockLeft, 3);
  const cNoTotal = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, {}, s.token);
  assert.equal(cNoTotal.status, 400, 'التأكيد بلا إجمالي متوقع مرفوض');
  const c2 = await (await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token)).json();
  assert.equal(c2.already, true, 'إعادة التأكيد لا تفعل شيئًا جديدًا');
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 3, 'الخصم مرة واحدة فقط');
});

test('الملخص المتقادم: تغيّر السعر أو إجمالي متوقع قديم → 409', async () => {
  const s = await signup('stale@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي', price: 500, stock: 4 }, s.token)).json();
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'د', phone: '01012345670', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  // إجمالي متوقع خاطئ (عميل بملخص قديم)
  const wrong = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: 1, termsFingerprint: o.order.termsFingerprint }, s.token);
  assert.equal(wrong.status, 409);
  // تغيّر السعر بعد الملخص
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { price: 550 }, s.token);
  const stale = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).stale, true);
});

test('تزامن المخزون: تأكيدان متوازيان على مخزون يكفي لواحد → نجاح واحد فقط', async () => {
  const s = await signup('race@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'سنيكرز', price: 800, stock: 3 }, s.token)).json();
  const o1 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'هـ', phone: '01012345671', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  const o2 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'و', phone: '01012345672', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  const [r1, r2] = await Promise.all([
    post(`/api/tenants/${s.tenantId}/orders/${o1.order.id}/confirm`, { expectedTotal: o1.order.total, termsFingerprint: o1.order.termsFingerprint, termsFingerprint: o1.order.termsFingerprint }, s.token),
    post(`/api/tenants/${s.tenantId}/orders/${o2.order.id}/confirm`, { expectedTotal: o2.order.total, termsFingerprint: o2.order.termsFingerprint, termsFingerprint: o2.order.termsFingerprint }, s.token),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 1, 'مخزون واحد فقط اتخصم — لا بيع بالسالب');
});

test('الإلغاء يعيد المخزون ذرّيًا، وتكراره idempotent', async () => {
  const s = await signup('cancel@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'شنطة', price: 300, stock: 2 }, s.token)).json();
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'ز', phone: '01012345673', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token);
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/status`, { status: 'canceled' }, s.token);
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/status`, { status: 'canceled' }, s.token);
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 2, 'المخزون رجع مرة واحدة فقط');
});

test('صلاحيات القسم: عضو بلا قسم orders لا يؤكد ولا يلخص', async () => {
  const owner = await signup('own3@x.com');
  const member = await signup('mem3@x.com');
  await post(`/api/tenants/${owner.tenantId}/members`, { email: 'mem3@x.com', sections: ['inbox'] }, owner.token);
  const p = await (await post(`/api/tenants/${owner.tenantId}/products`, { title: 'ساعة', price: 1000, stock: 1 }, owner.token)).json();
  assert.equal((await post(`/api/tenants/${owner.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ح', phone: '01012345674', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/orders/ord_fake/confirm`, {}, member.token)).status, 403);
});

test('حجز هويات المشغّلين: التسجيل العام بإيميل القائمة مرفوض، والترقية تلغي الجلسات وكلمة السر القديمة', async () => {
  // التسجيل العام بإيميل مشغّل مرفوض تمامًا — لا هوية قابلة للادعاء المسبق
  const reserved = await post('/api/signup', { email: 'op@wakeel.app', password: 'password123', businessName: 'ادعاء' });
  assert.equal(reserved.status, 403);
  // حساب عادي ثم ترقية عبر قناة التوفير: الجلسة وكلمة السر القديمة تموتان
  const victim = await signup('future-op@x.com');
  const oldToken = victim.token;
  assert.equal((await get('/api/me', oldToken)).status, 200);
  // محاكاة grant-operator: إعادة تعيين كلمة السر + حذف الجلسات + المنح (نفس SQL السكربت)
  await pools.adminPool.query("update users set is_platform_admin = true, password_hash = crypt('new-secret-pass', gen_salt('bf')) where email = $1", ['future-op@x.com']);
  await pools.adminPool.query("delete from sessions where user_id = (select id from users where email = 'future-op@x.com')");
  assert.equal((await get('/api/me', oldToken)).status, 401, 'جلسة ما قبل الترقية ملغاة');
  assert.equal((await post('/api/login', { email: 'future-op@x.com', password: 'password123' })).status, 401, 'كلمة السر القديمة ماتت');
  const fresh = await post('/api/login', { email: 'future-op@x.com', password: 'new-secret-pass' });
  assert.equal(fresh.status, 200);
  const me = await (await get('/api/me', (await fresh.json()).token)).json();
  assert.equal(me.isPlatformAdmin, true);
});

test('مصفوفة الانتقالات: مسارات غير مسموحة 409 والمسار الصحيح يعمل', async () => {
  const s = await signup('trans@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'شنطة', price: 300, stock: 3 }, s.token)).json();
  const mk = async () => (await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 1, customerName: 'ز', phone: '01012345675', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json()).order;
  const st = (oid, status) => post(`/api/tenants/${s.tenantId}/orders/${oid}/status`, { status }, s.token);
  const cf = (o) => post(`/api/tenants/${s.tenantId}/orders/${o.id}/confirm`, { expectedTotal: o.total, termsFingerprint: o.termsFingerprint, termsFingerprint: o.termsFingerprint }, s.token);

  const o1 = await mk();
  assert.equal((await st(o1.id, 'shipped')).status, 409, 'summary → shipped ممنوع قبل التأكيد');
  await cf(o1);
  assert.equal((await st(o1.id, 'delivered')).status, 409, 'confirmed → delivered يتخطى الشحن');
  assert.equal((await st(o1.id, 'shipped')).status, 200, 'confirmed → shipped مسموح');
  assert.equal((await st(o1.id, 'delivered')).status, 200, 'shipped → delivered مسموح');
  assert.equal((await st(o1.id, 'canceled')).status, 409, 'delivered نهائية — لا إلغاء بعدها');

  const o2 = await mk();
  await cf(o2);
  assert.equal((await st(o2.id, 'canceled')).status, 200, 'confirmed → canceled مسموح');
  assert.equal((await st(o2.id, 'shipped')).status, 409, 'canceled نهائية — لا شحن بعدها');
  const again = await st(o2.id, 'canceled');
  assert.equal(again.status, 200);
  assert.equal((await again.json()).already, true, 'تكرار نفس الحالة idempotent');
});

test('حالات حدية للمخزون: سالب مرفوض، تصفير المخزون يمنع التأكيد، الإلغاء يعيده', async () => {
  const s = await signup('stock@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'حذاء', price: 400, stock: 2 }, s.token)).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { stock: -1 }, s.token)).status, 400, 'مخزون سالب مرفوض');
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { price: -5 }, s.token)).status, 400, 'سعر سالب مرفوض');

  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 2, customerName: 'ط', phone: '01012345676', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  // صفّر المخزون بعد الملخص — التأكيد يجب أن يفشل بنقص المخزون
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { stock: 0 }, s.token);
  const noStock = await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token);
  assert.equal(noStock.status, 409);
  assert.equal((await noStock.json()).stock, 0);
  // أعد المخزون وأكّد ثم ألغِ — المخزون يرجع ولا يتضاعف بالإلغاء المكرر
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { stock: 2 }, s.token);
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token)).status, 200);
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/status`, { status: 'canceled' }, s.token);
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/status`, { status: 'canceled' }, s.token);
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 2, 'إلغاء مكرر لا يضاعف المخزون المرجع');
});

// حد تنبيه المخزون المملوك للتاجر (تعليمات المالك الصوتية 2026-11-22):
// المالك يحدد الحد لكل منتج، والتنبيه يُحسب عند كل قراءة — لا يظهر أي عدد للمتسوق.
test('حد تنبيه المخزون: يحدده المالك لكل منتج ويُحسب عند كل قراءة', async () => {
  const s = await signup('lowstock@x.com');
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت', price: 250, stock: 10 }, s.token)).json();
  // بلا حد: لا تنبيه
  let alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0);
  // حد سالب أو كسري مرفوض
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: -1 }, s.token)).status, 400);
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 1.5 }, s.token)).status, 400);
  // المالك يحدد 5
  const upd = await (await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 5 }, s.token)).json();
  assert.equal(upd.product.lowStockThreshold, 5);
  // المخزون 10 > 5: لا تنبيه، والقائمة تحمل العلم محسوبًا
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0);
  let prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].lowStock, false);
  // نزول المخزون إلى 5 (طلب مؤكد 5 قطع): يظهر التنبيه عند القراءة التالية
  const o = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 5, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint, termsFingerprint: o.order.termsFingerprint }, s.token);
  // الحدث فُتح لحظيًا في معاملة التأكيد نفسها — قبل أي قراءة للتنبيهات (لا عبور يفوت بين القراءات)
  const openNow = await pools.adminPool.query('select count(*)::int n from stock_alert_events where resolved_at is null');
  assert.equal(openNow.rows[0].n, 1, 'الحدث موجود لحظة العبور قبل أي قراءة');
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 1);
  assert.equal(alerts.alerts[0].stock, 5);
  assert.equal(alerts.unread, 1, 'حدث غير مقروء فُتح عند العبور');
  const alertId = alerts.alerts[0].id;
  prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].lowStock, true, 'العلم محسوب عند القراءة');
  // قراءة متكررة لا تكرر الحدث المفتوح
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 1, 'لا ازدواج مع تكرار القراءة');
  assert.equal(alerts.alerts[0].id, alertId);
  // التعليم كمقروء — idempotent
  await post(`/api/tenants/${s.tenantId}/stock/alerts/${alertId}/read`, {}, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.unread, 0, 'مقروء لا يعود غير مقروء');
  assert.ok(alerts.alerts[0].readAt);
  // إعادة التخزين فوق الحد تغلق الحدث لحظيًا في معاملة التعديل — قبل أي قراءة
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { stock: 20 }, s.token);
  const openAfterRestock = await pools.adminPool.query('select count(*)::int n from stock_alert_events where resolved_at is null');
  assert.equal(openAfterRestock.rows[0].n, 0, 'الإغلاق لحظي مع إعادة التخزين');
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0, 'إعادة التخزين تغلق التنبيه');
  // عبور جديد بعد الإغلاق يفتح حدثًا جديدًا مختلفًا
  const o2 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 16, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/orders/${o2.order.id}/confirm`, { expectedTotal: o2.order.total, termsFingerprint: o2.order.termsFingerprint, termsFingerprint: o2.order.termsFingerprint }, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 1, 'العبور المتكرر يفتح حدثًا جديدًا');
  assert.notEqual(alerts.alerts[0].id, alertId);
  assert.equal(alerts.unread, 1);
  // تغيير الحد نفسه عبور بالتعريف: رفعه فوق المخزون الحالي يفتح، وخفضه يغلق
  await post(`/api/tenants/${s.tenantId}/stock/alerts/${alerts.alerts[0].id}/read`, {}, s.token);
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 1 }, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0, 'خفض الحد دون المخزون يغلق التنبيه');
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 10 }, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 1, 'رفع الحد فوق المخزون يفتح تنبيهًا');
  // إلغاء الحد (null) يغلق التنبيه
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: null }, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0);
  // تعليم تنبيه مغلق أو غير موجود 404
  assert.equal((await post(`/api/tenants/${s.tenantId}/stock/alerts/sae_missing/read`, {}, s.token)).status, 404);

  // شكل المراجع بالضبط: إلغاء أوردر مؤكد يعيد المخزون — الحدث يُغلق لحظيًا (trigger 033)
  // بلا انتظار قراءة، والهبوط اللاحق يفتح حدثًا جديدًا غير مقروء لا إعادة استخدام للمقروء
  await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 5, stock: 6 }, s.token);
  const o3 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 3, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/orders/${o3.order.id}/confirm`, { expectedTotal: o3.order.total, termsFingerprint: o3.order.termsFingerprint, termsFingerprint: o3.order.termsFingerprint }, s.token);
  let open = (await pools.adminPool.query('select count(*)::int n from stock_alert_events where resolved_at is null')).rows[0].n;
  assert.equal(open, 1, 'الخصم المؤكد فتح حدثًا (3 <= 5)');
  const st = await post(`/api/tenants/${s.tenantId}/orders/${o3.order.id}/status`, { status: 'canceled' }, s.token);
  assert.equal(st.status, 200, 'إلغاء المؤكد مسار مدعوم');
  open = (await pools.adminPool.query('select count(*)::int n from stock_alert_events where resolved_at is null')).rows[0].n;
  assert.equal(open, 0, 'استرداد المخزون بالإلغاء أغلق الحدث في نفس المعاملة — بلا حدث قديم عالق');
  const o4 = await (await post(`/api/tenants/${s.tenantId}/orders`, { productId: p.product.id, qty: 3, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان تجريبي' }, s.token)).json();
  await post(`/api/tenants/${s.tenantId}/orders/${o4.order.id}/confirm`, { expectedTotal: o4.order.total, termsFingerprint: o4.order.termsFingerprint, termsFingerprint: o4.order.termsFingerprint }, s.token);
  alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 1, 'الهبوط بعد الإلغاء فتح حدثًا جديدًا');
  assert.equal(alerts.unread, 1, 'الحدث الجديد غير مقروء — لا إعادة استخدام لحدث مقروء قديم');
  // غير العضو مرفوض
  const other = await signup('lowstock2@x.com');
  assert.equal((await get(`/api/tenants/${s.tenantId}/stock/alerts`, other.token)).status, 404);
  // صلاحيات الدور مصرَّحة: عضو بقسم المنتجات يرى التنبيهات (يدير المنتجات والمخزون)،
  // وعضو بقسم آخر مرفوض، وكلاهما لا يرى شيئًا عن نشاط غير نشاطه
  const memberP = await signup('lowstock-memberp@x.com');
  await post(`/api/tenants/${s.tenantId}/members`, { email: 'lowstock-memberp@x.com', sections: ['products'] }, s.token);
  assert.equal((await get(`/api/tenants/${s.tenantId}/stock/alerts`, memberP.token)).status, 200, 'عضو قسم المنتجات يرى التنبيهات');
  const memberO = await signup('lowstock-membero@x.com');
  await post(`/api/tenants/${s.tenantId}/members`, { email: 'lowstock-membero@x.com', sections: ['orders'] }, s.token);
  assert.equal((await get(`/api/tenants/${s.tenantId}/stock/alerts`, memberO.token)).status, 403, 'عضو بغير قسم المنتجات مرفوض');
  assert.equal((await post(`/api/tenants/${s.tenantId}/products/${p.product.id}`, { lowStockThreshold: 7 }, memberO.token)).status, 403, 'تعيين الحد يتبع نفس القسم');
});

test('ترقية 034 (بذر الأحداث القائمة): منتج كان تحت حدّه قبل تفعيل المزامنة يحصل على حدث عند الترقية، وإعادة التشغيل لا تضاعف', async () => {
  const s = await signup('backfill@x.com');
  const adm = pools.adminPool;
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'منتج قديم', price: 10, stock: 1 }, s.token)).json();
  // محاكاة حالة ما قبل 033: كتابة الحد على منتج منخفض المخزون مع تعطيل الزناد — لا حدث يُفتح
  await adm.query('alter table products disable trigger products_stock_alert_sync');
  await adm.query('update products set low_stock_threshold = 5 where id = $1', [p.product.id]);
  await adm.query('alter table products enable trigger products_stock_alert_sync');
  let n = (await adm.query('select count(*)::int c from stock_alert_events where product_id = $1 and resolved_at is null', [p.product.id])).rows[0].c;
  assert.equal(n, 0, 'قبل البذر: المنتج القائم تحت حدّه بلا حدث — فجوة الترقية نفسها');
  // تشغيل ترقية 034 من ملفها: تفتح حدثًا واحدًا بالمخزون والحد الحاليين
  const sql = await readFile(new URL('../migrations/034_stock_alert_backfill.sql', import.meta.url), 'utf8');
  await adm.query(sql);
  const rows = (await adm.query('select new_stock, threshold, tenant_id from stock_alert_events where product_id = $1 and resolved_at is null', [p.product.id])).rows;
  assert.equal(rows.length, 1, 'البذر فتح حدثًا واحدًا');
  assert.equal(rows[0].new_stock, 1);
  assert.equal(rows[0].threshold, 5);
  assert.equal(rows[0].tenant_id, s.tenantId, 'النشاط مشتق من صف المنتج');
  // يظهر للمالك كغير مقروء
  const alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.unread, 1);
  // إعادة تشغيل الترقية (بيئة أُعيد تطبيقها) لا تُنشئ ازدواجًا
  await adm.query(sql);
  n = (await adm.query('select count(*)::int c from stock_alert_events where product_id = $1 and resolved_at is null', [p.product.id])).rows[0].c;
  assert.equal(n, 1, 'إعادة التشغيل لا تضاعف الحدث المفتوح');
});

test('ترقية 035 (تصفية المتقادم): حدث مفتوح لمنتج زال عنه الشرط يُغلق عند الترقية، وإعادة التشغيل غير ضارة', async () => {
  const s = await signup('reconcile@x.com');
  const adm = pools.adminPool;
  const p = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'منتج متعافٍ', price: 10, stock: 1 }, s.token)).json();
  const seed = await readFile(new URL('../migrations/034_stock_alert_backfill.sql', import.meta.url), 'utf8');
  const fix = await readFile(new URL('../migrations/035_stock_alert_reconcile.sql', import.meta.url), 'utf8');
  // حالة ما قبل 033: حدث مفتوح ثم تعافى المخزون بلا زناد — الحدث يبقى متقادمًا
  await adm.query('alter table products disable trigger products_stock_alert_sync');
  await adm.query('update products set low_stock_threshold = 5 where id = $1', [p.product.id]);
  await adm.query(seed); // يفتح الحدث كما كانت ستفعل الترقية على البيانات القديمة
  await adm.query('update products set stock = 50 where id = $1', [p.product.id]);
  await adm.query('alter table products enable trigger products_stock_alert_sync');
  let n = (await adm.query('select count(*)::int c from stock_alert_events where product_id = $1 and resolved_at is null', [p.product.id])).rows[0].c;
  assert.equal(n, 1, 'قبل التصفية: حدث متقادم مفتوح رغم زوال الشرط — الفجوة نفسها');
  await adm.query(fix);
  n = (await adm.query('select count(*)::int c from stock_alert_events where product_id = $1 and resolved_at is null', [p.product.id])).rows[0].c;
  assert.equal(n, 0, 'التصفية أغلقت الحدث المتقادم');
  const alerts = await (await get(`/api/tenants/${s.tenantId}/stock/alerts`, s.token)).json();
  assert.equal(alerts.alerts.length, 0, 'لا تنبيه للمالك بعد زوال الشرط');
  await adm.query(fix); // إعادة تشغيل غير ضارة
  n = (await adm.query('select count(*)::int c from stock_alert_events where product_id = $1', [p.product.id])).rows[0].c;
  assert.equal(n, 1, 'السجل يبقى محفوظًا مغلقًا — تصفية لا حذف');
});
