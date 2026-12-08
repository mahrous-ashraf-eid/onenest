import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 22: صلاحية تعليم الدفع للمالك حصرًا، قواعد حالة الدفع/الأوردر الصريحة،
// هوية مسودة الأوردر، بيانات استقبال التحويل + تدقيقها (043)، تأكيد العميل من قناته.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5447';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const put = (path, body, token) => call(path, { method: 'PUT', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

let A, M, prodId, chan;
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  A = await signup('owner22@x.com');
  M = await signup('member22@x.com');
  const T = `/api/tenants/${A.tenantId}`;
  await post(`${T}/members`, { email: 'member22@x.com', sections: ['orders'] }, A.token);
  prodId = (await (await post(`${T}/products`, { title: 'هودي', price: 100, stock: 50 }, A.token)).json()).product.id;
  chan = (await (await post(`${T}/channels`, { name: 'صفحة' }, A.token)).json());
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const T = () => `/api/tenants/${A.tenantId}`;
const mkTransfer = async (paymentMethod = 'instapay') =>
  (await (await post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'سارة', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان', paymentMethod, paymentReference: 'R1' }, A.token)).json()).order;

test('تعليم الدفع للمالك حصرًا: عضو بقسم الأوردرات يُرفض 403', async () => {
  const o = await mkTransfer();
  const asMember = await post(`${T()}/orders/${o.id}/payment`, { action: 'verify' }, M.token);
  assert.equal(asMember.status, 403, 'عضو بقسم orders لا يعلّم وصول مال');
  const asOwner = await post(`${T()}/orders/${o.id}/payment`, { action: 'verify' }, A.token);
  assert.equal(asOwner.status, 200);
  assert.equal((await asOwner.json()).order.paymentStatus, 'verified');
});

test('قواعد صريحة: أوردر ملغي لا يُعلَّم مدفوعًا ولا مرفوضًا', async () => {
  const o = await mkTransfer();
  await post(`${T()}/orders/${o.id}/cancel`, {}, A.token);
  assert.equal((await post(`${T()}/orders/${o.id}/payment`, { action: 'verify' }, A.token)).status, 409);
  assert.equal((await post(`${T()}/orders/${o.id}/payment`, { action: 'reject' }, A.token)).status, 409);
});

test('قواعد صريحة: تأكيد تحويل غير متحقق يتطلب تجاوزًا صريحًا — «مؤكد» لا يعني «مدفوع»', async () => {
  const pending = await mkTransfer('vodafone_cash');
  const blocked = await post(`${T()}/orders/${pending.id}/confirm`, { expectedTotal: pending.total, termsFingerprint: pending.termsFingerprint }, A.token);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).unpaidTransfer, true, 'تحذير دفع صريح لا تأكيد صامت');
  const forced = await post(`${T()}/orders/${pending.id}/confirm`, { expectedTotal: pending.total, termsFingerprint: pending.termsFingerprint, allowUnpaid: true }, A.token);
  assert.equal(forced.status, 200, 'التجاوز الواعي من المالك مسموح وموثّق');
  const rejected = await mkTransfer('instapay');
  await post(`${T()}/orders/${rejected.id}/payment`, { action: 'reject' }, A.token);
  assert.equal((await post(`${T()}/orders/${rejected.id}/confirm`, { expectedTotal: rejected.total, termsFingerprint: rejected.termsFingerprint }, A.token)).status, 409, 'مرفوض الدفع يتطلب تجاوزًا أيضًا');
  const cod = await mkTransfer('cod');
  assert.equal((await post(`${T()}/orders/${cod.id}/confirm`, { expectedTotal: cod.total, termsFingerprint: cod.termsFingerprint, termsFingerprint: cod.termsFingerprint }, A.token)).status, 200, 'COD يؤكد بلا تحقق مسبق — الدفع عند الاستلام');
});

test('هوية المسودة: إعادة الإرسال والتعديل يحدّثان المسودة نفسها، والمؤكدة تُغلق', async () => {
  const d = 'draft-' + Date.now();
  const o1 = (await (await post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'منى', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'ع', draftId: d }, A.token)).json()).order;
  const o2 = (await (await post(`${T()}/orders`, { productId: prodId, qty: 3, customerName: 'منى', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'ع', draftId: d }, A.token)).json());
  assert.equal(o2.order.id, o1.id, 'نفس المسودة لا أوردر ثانٍ');
  assert.equal(o2.draftExisting, true);
  assert.equal(o2.order.total, 3 * 100 + 60, 'التعديل يعيد الحساب من القاعدة');
  assert.equal((await post(`${T()}/orders/${o1.id}/confirm`, { expectedTotal: 360, termsFingerprint: o2.order.termsFingerprint }, A.token)).status, 200);
  const closed = await post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'منى', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'ع', draftId: d }, A.token);
  assert.equal(closed.status, 409, 'مسودة مؤكدة مغلقة للتعديل');
  assert.equal((await closed.json()).draftClosed, true);
});

test('بيانات استقبال التحويل: كتابة المالك فقط + سجل تدقيق + قراءة العضو', async () => {
  assert.equal((await put(`${T()}/payment-instructions`, { vodafoneCashNumber: '01012345678' }, M.token)).status, 403);
  assert.equal((await put(`${T()}/payment-instructions`, { vodafoneCashNumber: '123' }, A.token)).status, 400, 'رقم غير صالح مرفوض');
  assert.equal((await put(`${T()}/payment-instructions`, { vodafoneCashNumber: '01099998888', instapayAddress: 'store@instapay', cashNote: 'كاش متاح' }, A.token)).status, 200);
  const g = await (await get(`${T()}/payment-instructions`, M.token)).json();
  assert.equal(g.instructions.vodafoneCashNumber, '01099998888');
  const audit = await (await get(`${T()}/payment-instructions/audit`, A.token)).json();
  assert.equal(audit.audit.length, 1, 'كل تغيير ناجح مسجل — والمرفوض تحققًا لا يُسجَّل');
  assert.equal(audit.audit[0].newValues.instapayAddress, 'store@instapay');
  assert.equal((await get(`${T()}/payment-instructions/audit`, M.token)).status, 403, 'التدقيق للمالك فقط');
});

test('تأكيد العميل من قناته: summary → customer_confirmed، idempotent، بلا خصم مخزون', async () => {
  const conv = (await (await fetch(`${base}/api/channels/${chan.channel.id}/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-channel-key': chan.secret }, body: JSON.stringify({ type: 'message', eventId: 'm1', customerName: 'عميل', body: 'عايز هودي' }) })).json());
  const created = await (await fetch(`${base}/api/channels/${chan.channel.id}/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-channel-key': chan.secret }, body: JSON.stringify({ type: 'order', eventId: 'o1', conversationId: conv.conversationId, productId: prodId, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان', paymentMethod: 'cod' }) })).json();
  const oid = created.order.id;
  const stockBefore = (await (await get(`${T()}/products`, A.token)).json()).products.find((p) => p.id === prodId).stock;
  const confirm = async (ev) => (await fetch(`${base}/api/channels/${chan.channel.id}/inbound`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-channel-key': chan.secret }, body: JSON.stringify({ type: 'order_confirm', eventId: ev, conversationId: created.conversationId, orderId: oid, termsFingerprint: created.order.termsFingerprint }) }));
  const c1 = await (await confirm('c1')).json();
  assert.equal(c1.confirm.status, 'customer_confirmed');
  const c2 = await (await confirm('c2')).json();
  assert.equal(c2.confirm.already, true, 'تكرار التأكيد idempotent');
  const dup = await (await confirm('c1')).json();
  assert.equal(dup.duplicate, true, 'إعادة تسليم الحدث بلا أثر ثانٍ');
  const stock = (await (await get(`${T()}/products`, A.token)).json()).products.find((p) => p.id === prodId).stock;
  assert.equal(stock, stockBefore, 'لا خصم عند تأكيد العميل — الخصم عند تأكيد المالك فقط');
  assert.equal((await post(`${T()}/orders/${oid}/confirm`, { expectedTotal: created.order.total, termsFingerprint: created.order.termsFingerprint, termsFingerprint: created.order.termsFingerprint }, A.token)).status, 200, 'تأكيد المالك يقبل customer_confirmed');
});

test('منتقي المحافظات: قائمة الخادم المدعومة متاحة لقسم الأوردرات', async () => {
  const r = await (await get(`${T()}/shipping-rates`, A.token)).json();
  assert.ok(r.rates.length >= 4);
  assert.ok(r.rates.find((x) => x.governorate === 'القاهرة'));
  assert.equal((await get(`${T()}/shipping-rates`)).status, 401);
});
