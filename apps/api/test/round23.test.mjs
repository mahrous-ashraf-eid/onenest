import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 23: blocker مراجعة 22 (سلطة موقّعة بجلسة على دوال بيانات الاستقبال) +
// ربط تأكيد العميل بالمحادثة والشروط الحالية + تجاوز الدفع للمالك موثّقًا +
// تعديل المسودة يبطل التأكيد/التحقق + إلغاء customer_confirmed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5448';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const put = (path, body, token) => call(path, { method: 'PUT', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

let A, M, prodId, chanRes;
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  A = await signup('owner23@x.com');
  M = await signup('member23@x.com');
  const T = `/api/tenants/${A.tenantId}`;
  await post(`${T}/members`, { email: 'member23@x.com', sections: ['orders'] }, A.token);
  prodId = (await (await post(`${T}/products`, { title: 'هودي', price: 100, stock: 50 }, A.token)).json()).product.id;
  chanRes = (await (await post(`${T}/channels`, { name: 'صفحة' }, A.token)).json());
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

const T = () => `/api/tenants/${A.tenantId}`;
const inb = (b, ch = chanRes) => call(`/api/channels/${ch.channel.id}/inbound`, { method: 'POST', body: JSON.stringify(b), headers: { 'x-channel-key': ch.secret } });

test('blocker مراجعة 22: user_id مزوّر بلا توقيع جلسة لا يغيّر بيانات الاستقبال', async () => {
  // اتصال مباشر بدور التطبيق: tenant_id + user_id مالك مزوّر، بلا جلسة موقّعة
  const forged = async (settings) => {
    const cl = await pools.appPool.connect();
    try {
      await cl.query('begin');
      for (const [k, v] of Object.entries({ 'app.tenant_id': A.tenantId, 'app.user_id': '', 'app.is_platform': 'off', 'app.tenant_sig': '', 'app.session_hash': '', 'app.channel_id': '', ...settings }))
        await cl.query('select set_config($1,$2,true)', [k, v]);
      return await cl.query("select set_payment_instructions('01066665555','evil@instapay',null) as r");
    } finally { await cl.query('rollback').catch(() => {}); cl.release(); }
  };
  // مالك حقيقي معرّفه معروف للمهاجم، بلا أي توقيع
  const ownerId = (await pools.adminPool.query('select user_id from memberships where tenant_id = $1 and role = $2', [A.tenantId, 'owner'])).rows[0].user_id;
  await assert.rejects(forged({ 'app.user_id': ownerId }), (e) => e.code === '42501', 'user_id مزوّر بلا جلسة ⇒ رفض');
  // توقيع قناة مُسرب + user_id مالك مزوّر — قناة لا تكتب إعدادات أبدًا
  const raw = (await pools.authPool.query('select issue_channel_context($1,$2) as ctx', [chanRes.channel.id, chanRes.secret])).rows[0].ctx;
  await assert.rejects(forged({ 'app.user_id': ownerId, 'app.tenant_sig': raw.slice(raw.indexOf(':') + 1), 'app.channel_id': chanRes.channel.id }), (e) => e.code === '42501', 'توقيع قناة + مالك مزوّر ⇒ رفض');
  // والتدقيق أيضًا ممنوع على القناة
  const auditTry = async () => {
    const cl = await pools.appPool.connect();
    try {
      await cl.query('begin');
      for (const [k, v] of Object.entries({ 'app.tenant_id': A.tenantId, 'app.user_id': '', 'app.tenant_sig': raw.slice(raw.indexOf(':') + 1), 'app.channel_id': chanRes.channel.id, 'app.session_hash': '' }))
        await cl.query('select set_config($1,$2,true)', [k, v]);
      return await cl.query('select get_payment_instructions_audit() as r');
    } finally { await cl.query('rollback').catch(() => {}); cl.release(); }
  };
  await assert.rejects(auditTry(), (e) => e.code === '42501');
  // المسار الشرعي ما زال يعمل: مالك بجلسة HTTP
  assert.equal((await put(`${T()}/payment-instructions`, { vodafoneCashNumber: '01011112222' }, A.token)).status, 200);
  const dbVal = (await pools.adminPool.query('select vodafone_cash_number v from tenant_payment_instructions where tenant_id = $1', [A.tenantId])).rows[0].v;
  assert.equal(dbVal, '01011112222', 'المحاولات المزوّرة لم تكتب — القيمة من جلسة المالك');
});

test('تأكيد العميل مربوط بالمحادثة والشروط الحالية بالضبط', async () => {
  const created = await (await inb({ type: 'order', eventId: 'b1', productId: prodId, qty: 2, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان', paymentMethod: 'cod' })).json();
  assert.ok(created.conversationId, 'الأوردر مربوط بمحادثة (أُنشئت تلقائيًا عند غيابها)');
  const oid = created.order.id, conv = created.conversationId;
  const fp = created.order.termsFingerprint;
  assert.ok(fp, 'إنشاء الأوردر يعيد بصمة الشروط');
  const cf = (ev, o = {}) => inb({ type: 'order_confirm', eventId: ev, conversationId: conv, orderId: oid, termsFingerprint: fp, ...o });
  // بلا محادثة أو بمحادثة أخرى ⇒ لا تأكيد
  assert.equal((await cf('x1', { conversationId: undefined })).status, 400);
  const other = await (await inb({ type: 'message', eventId: 'm-other', customerName: 'غريب', body: 'أكّد' })).json();
  const cross = await cf('x2', { conversationId: other.conversationId });
  assert.equal(cross.status, 404, '052: «غير موجود» الموحّد 404 — لا كشف وجود');
  assert.match((await cross.json()).error, /غير موجود/, 'محادثة أخرى ترى «غير موجود» الموحّد');
  // بصمة قديمة (شروط تغيّرت) ⇒ رفض صريح
  const stale = await cf('x3', { termsFingerprint: fp.split('').reverse().join('') });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /تغيّرت/, 'تأكيد على شروط غير حالية مرفوض');
  // الصحيح: نفس المحادثة + نفس الإجمالي
  const ok = await cf('x4');
  assert.equal((await ok.json()).confirm.status, 'customer_confirmed');
  assert.equal((await (await cf('x5')).json()).confirm.already, true, 'حدث جديد لنفس الحالة idempotent');
  assert.equal((await (await cf('x4')).json()).duplicate, true, 'إعادة نفس الحدث duplicate بلا 500');
  // إلغاء customer_confirmed متاح للمالك
  assert.equal((await post(`${T()}/orders/${oid}/cancel`, {}, A.token)).status, 200);
  // وبعد الإلغاء لا تأكيد عميل
  assert.equal((await cf('x6')).status, 409);
});

test('تعديل المسودة يبطل تأكيد العميل وتحقق الدفع السابقين', async () => {
  const d = 'inv-' + Date.now();
  const mk = (over) => post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'منى', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'ع', paymentMethod: 'instapay', paymentReference: 'R', draftId: d, ...over }, A.token);
  const o = (await (await mk()).json()).order;
  await post(`${T()}/orders/${o.id}/payment`, { action: 'verify' }, A.token);
  const upd = await (await mk({ qty: 4, paymentReference: 'R2' })).json();
  assert.equal(upd.order.id, o.id);
  const row = (await pools.adminPool.query('select status, payment_status ps, (payment_verified_at is not null) pv, (unpaid_override_at is not null) uo, total::float8 t from orders where id = $1', [o.id])).rows[0];
  assert.equal(row.status, 'summary', 'تعديل المسودة يعيدها ملخصًا');
  assert.equal(row.ps, 'awaiting_verification', 'التحقق السابق باطل — يُعاد انتظاره');
  assert.equal(row.pv, false, 'payment_verified_at لا ينجو من تعديل الشروط');
  assert.equal(row.t, 4 * 100 + 60);
});

test('تجاوز الشحن بلا تحصيل: للمالك فقط وموثّق باسمه ووقته', async () => {
  const o = (await (await post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'س', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'ع', paymentMethod: 'vodafone_cash' }, A.token)).json()).order;
  const asMember = await post(`${T()}/orders/${o.id}/confirm`, { expectedTotal: o.total, termsFingerprint: o.termsFingerprint, allowUnpaid: true }, M.token);
  assert.equal(asMember.status, 403, 'عضو لا يتجاوز الدفع غير المتحقق');
  const asOwner = await post(`${T()}/orders/${o.id}/confirm`, { expectedTotal: o.total, termsFingerprint: o.termsFingerprint, allowUnpaid: true }, A.token);
  assert.equal(asOwner.status, 200);
  const row = (await pools.adminPool.query('select unpaid_override_by is not null as uo, unpaid_override_at is not null as ut from orders where id = $1', [o.id])).rows[0];
  assert.equal(row.uo && row.ut, true, 'التجاوز موثّق بمن نفّذه ومتى');
});

test('بصمة الشروط: تعديل يبقي الإجمالي كما هو يبطل التأكيد أيضًا', async () => {
  const created = await (await inb({ type: 'order', eventId: 'fp1', productId: prodId, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان أول', paymentMethod: 'cod' })).json();
  const oid = created.order.id, conv = created.conversationId, fp = created.order.termsFingerprint;
  const cf = (ev, f) => inb({ type: 'order_confirm', eventId: ev, conversationId: conv, orderId: oid, termsFingerprint: f });
  // تعديل عنوان فقط (الإجمالي ثابت) — على مستوى القاعدة نفسها: المُشغّل يغيّر البصمة
  await pools.adminPool.query('update orders set address_details = $1 where id = $2', ['عنوان معدّل', oid]);
  const fp2 = (await pools.adminPool.query('select terms_fingerprint f from orders where id = $1', [oid])).rows[0].f;
  assert.notEqual(fp2, fp, 'المُشغّل يعيد حساب البصمة على أي تعديل');
  const stale = await cf('fp2', fp);
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /تغيّرت/, 'تأكيد ببصمة قديمة مرفوض رغم ثبات الإجمالي');
  // بلا بصمة ⇒ 400
  assert.equal((await inb({ type: 'order_confirm', eventId: 'fp3', conversationId: conv, orderId: oid })).status, 400);
  // البصمة الحالية تؤكد
  assert.equal((await (await cf('fp4', fp2)).json()).confirm.status, 'customer_confirmed');
});

test('تجاوز الدفع لا يُوثَّق إلا مع تأكيد ناجح فعلًا (مراجعة 23)', async () => {
  const d = 'ov-' + Date.now();
  const cr = await post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان', paymentMethod: 'instapay', draftId: d }, A.token);
  const ord = (await cr.json()).order;
  // محاولة تجاوز من المالك بإجمالي خاطئ: تفشل ولا تترك أثر توثيق
  assert.equal((await post(`${T()}/orders/${ord.id}/confirm`, { expectedTotal: ord.total + 1, termsFingerprint: ord.termsFingerprint, allowUnpaid: true }, A.token)).status, 409);
  let r = (await pools.adminPool.query('select unpaid_override_by, unpaid_override_at, status from orders where id = $1', [ord.id])).rows[0];
  assert.equal(r.unpaid_override_by, null, 'تأكيد فاشل لا يوثَّق كتجاوز');
  assert.equal(r.status, 'summary');
  // تأكيد ناجح بالتجاوز: يوثَّق اسم المالك والوقت ويظهران في القائمة
  assert.equal((await post(`${T()}/orders/${ord.id}/confirm`, { expectedTotal: ord.total, termsFingerprint: ord.termsFingerprint, allowUnpaid: true }, A.token)).status, 200);
  r = (await pools.adminPool.query('select unpaid_override_by, unpaid_override_at, status from orders where id = $1', [ord.id])).rows[0];
  const ownerId = (await pools.adminPool.query('select user_id from memberships where tenant_id = $1 and role = $2', [A.tenantId, 'owner'])).rows[0].user_id;
  assert.equal(r.unpaid_override_by, ownerId, 'تأكيد ناجح يوثِّق المالك');
  assert.ok(r.unpaid_override_at);
  const lst = await (await fetch(`${base}${T()}/orders`, { headers: { authorization: 'Bearer ' + A.token } })).json();
  assert.ok(lst.orders.find((o) => o.id === ord.id).unpaidOverrideAt, 'حقل التجاوز ظاهر في قائمة الأوردرات');
});

test('تأكيد التاجر مربوط ببصمة الشروط: تعديل بنفس الإجمالي يبطله (مراجعة 23c)', async () => {
  const d = 'fp-m-' + Date.now();
  const mk = (o = {}) => post(`${T()}/orders`, { productId: prodId, qty: 1, customerName: 'منى', phone: '01055544433', governorate: 'القاهرة', addressDetails: 'addr', paymentMethod: 'cod', draftId: d, ...o }, A.token);
  const o1 = (await (await mk()).json()).order;
  assert.ok(o1.termsFingerprint, 'إنشاء المسودة يعيد البصمة');
  await mk({ phone: '01099988877' }); // نفس الإجمالي، هاتف مختلف
  const stale = await post(`${T()}/orders/${o1.id}/confirm`, { expectedTotal: o1.total, termsFingerprint: o1.termsFingerprint }, A.token);
  assert.equal(stale.status, 409, 'بصمة قديمة بعد تعديل بنفس الإجمالي مرفوضة');
  assert.equal((await stale.json()).stale, true);
  assert.equal((await post(`${T()}/orders/${o1.id}/confirm`, { expectedTotal: o1.total }, A.token)).status, 400, 'بلا بصمة 400');
  const cur = (await (await fetch(`${base}${T()}/orders`, { headers: { authorization: 'Bearer ' + A.token } })).json()).orders.find((x) => x.id === o1.id);
  assert.ok(cur.termsFingerprint, 'القائمة تعيد البصمة');
  assert.equal((await post(`${T()}/orders/${o1.id}/confirm`, { expectedTotal: o1.total, termsFingerprint: cur.termsFingerprint }, A.token)).status, 200, 'البصمة الحالية تؤكد');
});
