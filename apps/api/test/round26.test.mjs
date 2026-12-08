import{fixtureDatabaseDir}from'./fixture-database.mjs';
// مراجعة 26: سياسة التأكيد التلقائي (049) — الطيار المستقل بحدود المالك.
// كل بوابة تُختبر بشكل استغلالها: بلا موافقة عميل، بتحويل غير متحقق، فوق السقف،
// فوق معدل الساعة، بسعر تغيّر، وبأوردر لم يدخل من القناة. «مؤكد» لا يعني «مدفوع».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT = '5595'; process.env.PG_DATA_DIR = fixtureDatabaseDir();
const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
let pools, server, base;
const raw = async (m, p, b, t, h = {}) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), ...h }, body: b ? JSON.stringify(b) : undefined }); return [r.status, await r.json().catch(() => ({}))]; };
let O, M, chan, productId;
const inb = (payload) => raw('POST', `/api/channels/${chan.channel.id}/inbound`, payload, null, { 'x-channel-key': chan.secret });
const setPolicy = (body, token) => raw('PUT', `/api/tenants/${O.tenantId}/auto-confirm-policy`, body, token || O.token);
// أوردر قناة كامل حتى موافقة العميل بالبصمة، يعيد { oid, conv, fp, confirm }
const channelOrderApproved = async (tag, over = {}) => {
  const o = (await inb({ type: 'order', productId, qty: 1, customerName: 'عميل ' + tag, phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'ac-' + tag + '-1', ...over }))[1];
  const oid = o.order.id, conv = o.conversationId, fp = o.order.termsFingerprint;
  const confirm = (await inb({ type: 'order_confirm', eventId: 'ac-' + tag + '-2', conversationId: conv, orderId: oid, termsFingerprint: fp }))[1];
  return { oid, conv, fp, confirm };
};
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  const repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  O = await repo.signup({ email: 'ac-o@x.test', password: 'password123', businessName: 'A', name: 'A' });
  M = await repo.signup({ email: 'ac-m@x.test', password: 'password123', businessName: 'B', name: 'B' });
  await raw('POST', `/api/tenants/${O.tenantId}/members`, { email: 'ac-m@x.test', sections: ['orders', 'settings'] }, O.token);
  productId = (await raw('POST', `/api/tenants/${O.tenantId}/products`, { title: 'هودي', price: 500, stock: 50 }, O.token))[1].product.id;
  chan = (await raw('POST', `/api/tenants/${O.tenantId}/channels`, { name: 'w' }, O.token))[1];
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('الافتراضي معطّل: موافقة العميل تبقي الأوردر customer_confirmed', async () => {
  const { oid, confirm } = await channelOrderApproved('d0');
  assert.equal(confirm.confirm.status, 'customer_confirmed');
  assert.equal(confirm.autoConfirm.auto, false, 'لا تأكيد تلقائي والسياسة معطلة');
  const row = await pools.adminPool.query('select status from orders where id=$1', [oid]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
});

test('الضبط: مالك فقط، تحقق القيم، تدقيق قديم/جديد، قراءة العضو', async () => {
  const [ms] = await setPolicy({ enabled: true, maxTotal: 1000, perHourCap: 20 }, M.token);
  assert.equal(ms, 403, 'العضو لا يضبط السياسة');
  const [bad] = await setPolicy({ enabled: true, maxTotal: -5, perHourCap: 20 });
  assert.equal(bad, 400);
  const [bad2] = await setPolicy({ enabled: 'نعم', maxTotal: 1000, perHourCap: 20 });
  assert.equal(bad2, 400, 'التفعيل منطقي صريح');
  const [ok, body] = await setPolicy({ enabled: true, maxTotal: 600, perHourCap: 3 });
  assert.equal(ok, 200);
  assert.deepEqual(body.policy, { enabled: true, maxTotal: 600, perHourCap: 3 });
  const [gs, g] = await raw('GET', `/api/tenants/${O.tenantId}/auto-confirm-policy`, null, M.token);
  assert.equal(gs, 200, 'العضو يقرأ السياسة');
  assert.equal(g.policy.enabled, true);
  const aud = await pools.adminPool.query('select old_values, new_values from tenant_auto_confirm_policy_audit order by id desc limit 1');
  assert.equal(aud.rows[0].new_values.maxTotal, 600);
  const B = await new Repo(pools).signup({ email: 'ac-b@x.test', password: 'password123', businessName: 'C', name: 'C' });
  const [xs] = await raw('GET', `/api/tenants/${O.tenantId}/auto-confirm-policy`, null, B.token);
  assert.equal(xs, 404, 'غير العضو 404');
});

test('كاش ضمن السقف: تأكيد تلقائي مع خصم مخزون وسجل، وإعادة التسليم idempotent', async () => {
  const { oid, confirm } = await channelOrderApproved('a1');
  assert.equal(confirm.autoConfirm.status, 'confirmed', JSON.stringify(confirm.autoConfirm));
  const row = await pools.adminPool.query('select o.status, p.stock from orders o join products p on p.id=o.product_id where o.id=$1', [oid]);
  assert.equal(row.rows[0].status, 'confirmed');
  assert.equal(Number(row.rows[0].stock), 49);
  const [ls, l] = await raw('GET', `/api/tenants/${O.tenantId}/auto-confirm-log`, null, O.token);
  assert.equal(ls, 200);
  assert.equal(l.log.filter((e) => e.orderId === oid).length, 1, 'سطر سجل واحد للأوردر');
  const [ms] = await raw('GET', `/api/tenants/${O.tenantId}/auto-confirm-log`, null, M.token);
  assert.equal(ms, 403, 'السجل للمالك فقط');
});

test('فوق سقف الإجمالي يبقى customer_confirmed — قرار مالك صريح', async () => {
  await setPolicy({ enabled: true, maxTotal: 100, perHourCap: 20 });
  const { oid, confirm } = await channelOrderApproved('a2');
  assert.equal(confirm.autoConfirm.auto, false);
  const row = await pools.adminPool.query('select status from orders where id=$1', [oid]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
});

test('تحويل غير متحقق لا يُؤكَّد آليًا أبدًا؛ الموثَّق يُؤكَّد', async () => {
  const un = await channelOrderApproved('a3', { paymentMethod: 'instapay', paymentReference: 'R9' });
  assert.equal(un.confirm.autoConfirm.auto, false, 'لا تأكيد آلي لتحويل غير متحقق');
  let row = await pools.adminPool.query('select status, payment_status from orders where id=$1', [un.oid]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  assert.equal(row.rows[0].payment_status, 'awaiting_verification');
  // المالك يوثّق وصول المبلغ — الشروط لم تتغير (البصمة لا تشمل حالة الدفع)،
  // فإعادة تأكيد العميل idempotent وتطلق التلقائي الآن: تحويل موثَّق + موافقة بصمة
  await raw('POST', `/api/tenants/${O.tenantId}/orders/${un.oid}/payment`, { action: 'verify' }, O.token);
  const again = (await inb({ type: 'order_confirm', eventId: 'ac-a3-3', conversationId: un.conv, orderId: un.oid, termsFingerprint: un.fp }))[1];
  assert.equal(again.confirm?.already, true, 'إعادة تأكيد بنفس البصمة idempotent');
  assert.equal(again.autoConfirm?.status, 'confirmed', 'التحويل الموثَّق يُؤكَّد آليًا: ' + JSON.stringify(again.autoConfirm));
  row = await pools.adminPool.query('select status, payment_status from orders where id=$1', [un.oid]);
  assert.equal(row.rows[0].status, 'confirmed');
  assert.equal(row.rows[0].payment_status, 'verified');
});

test('سقف الساعة: يتوقف التلقائي عنده ويستمر اليدوي', async () => {
  // السقف على سجل المستأجر كله — نضبطه ديناميكيًا: الموجود + 1
  const n = (await pools.adminPool.query("select count(*)::int n from auto_confirm_log where created_at > now() - interval '1 hour'")).rows[0].n;
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: n + 1 });
  const first = await channelOrderApproved('h1');
  assert.equal(first.confirm.autoConfirm.status, 'confirmed', JSON.stringify(first.confirm.autoConfirm));
  const second = await channelOrderApproved('h2');
  assert.equal(second.confirm.autoConfirm.auto, false, 'الثاني فوق سقف الساعة');
  const row = await pools.adminPool.query('select status from orders where id=$1', [second.oid]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
});

test('سعر تغيّر بعد موافقة العميل: لا تأكيد آلي على شروط غير المعروضة', async () => {
  // سقف تحت الإجمالي يمنع التلقائي عند الموافقة الأولى — الأوردر يبقى customer_confirmed
  await setPolicy({ enabled: true, maxTotal: 100, perHourCap: 20 });
  const o = (await inb({ type: 'order', productId, qty: 1, customerName: 'عميل pc', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'ac-pc-1' }))[1];
  const c1 = (await inb({ type: 'order_confirm', eventId: 'ac-pc-2', conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint }))[1];
  assert.equal(c1.autoConfirm.auto, false);
  // المالك يغيّر السعر ثم يرفع السقف — إعادة التأكيد تطلق محاولة تلقائية تكتشف السعر الجديد
  await raw('POST', `/api/tenants/${O.tenantId}/products/${productId}`, { price: 550 }, O.token);
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
  const stale = (await inb({ type: 'order_confirm', eventId: 'ac-pc-3', conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint }))[1];
  assert.equal(stale.autoConfirm?.auto, false, 'لا تأكيد آلي والسعر تغيّر: ' + JSON.stringify(stale.autoConfirm));
  let row = await pools.adminPool.query('select status from orders where id=$1', [o.order.id]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  // إعادة السعر كما وافق العميل تسمح بالتلقائي — البوابة هي التغيّر لا السعر نفسه
  await raw('POST', `/api/tenants/${O.tenantId}/products/${productId}`, { price: 500 }, O.token);
  const ok = (await inb({ type: 'order_confirm', eventId: 'ac-pc-4', conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint }))[1];
  assert.equal(ok.autoConfirm?.status, 'confirmed', JSON.stringify(ok.autoConfirm));
  row = await pools.adminPool.query('select status from orders where id=$1', [o.order.id]);
  assert.equal(row.rows[0].status, 'confirmed');
});

test('تعطيل السياسة يوقف التلقائي فورًا', async () => {
  await setPolicy({ enabled: false, maxTotal: 10000, perHourCap: 20 });
  const { oid, confirm } = await channelOrderApproved('off1');
  assert.equal(confirm.autoConfirm.auto, false);
  const row = await pools.adminPool.query('select status from orders where id=$1', [oid]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
});

test('مراجعة 26: سقف الساعة مسلسل — 8 موافقات متزامنة بسقف 1 تؤكد واحدة فقط', async () => {
  // تجهيز 8 أوردرات قناة بحالة ملخص، ثم موافقات متزامنة فعلًا (معاملات PG منفصلة)
  const n = (await pools.adminPool.query("select count(*)::int n from auto_confirm_log where created_at > now() - interval '1 hour'")).rows[0].n;
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: n + 1 });
  const ords = [];
  for (let i = 0; i < 8; i++) {
    const o = (await inb({ type: 'order', productId, qty: 1, customerName: 'عميل سباق ' + i, phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'race-' + i + '-1' }))[1];
    ords.push(o);
  }
  const results = await Promise.all(ords.map((o, i) =>
    inb({ type: 'order_confirm', eventId: 'race-' + i + '-2', conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint })));
  const autos = results.filter((r) => r[1].autoConfirm?.status === 'confirmed');
  assert.equal(autos.length, 1, `تأكيد آلي واحد بالضبط تحت التزامن — لا ${autos.length}`);
  const db = await pools.adminPool.query("select count(*)::int n from orders where status='confirmed' and id = any($1)", [ords.map((o) => o.order.id)]);
  assert.equal(db.rows[0].n, 1);
  const rest = await pools.adminPool.query("select count(*)::int n from orders where status='customer_confirmed' and id = any($1)", [ords.map((o) => o.order.id)]);
  assert.equal(rest.rows[0].n, 7, 'الباقي ينتظر تأكيد المالك اليدوي');
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
});

test('مراجعة 26/051: توثيق الدفع قبل موافقة المتسوّق لا يبطل بصمته — والتحويل الموثّق يتأكد آليًا', async () => {
  await setPolicy({ enabled: true, maxTotal: 10000, perHourCap: 20 });
  const o = (await inb({ type: 'order', productId, qty: 1, customerName: 'عميل تحويل مبكر', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', paymentMethod: 'vodafone_cash', paymentReference: 'VC-051', eventId: 'sf-051-1' }))[1];
  // المالك يوثّق وصول التحويل قبل أن يوافق المتسوّق — تتغير البصمة الكاملة (تشمل حالة الدفع) ولا تتغير بصمة المتسوّق
  const v = await raw('POST', `/api/tenants/${O.tenantId}/orders/${o.order.id}/payment`, { action: 'verify' }, O.token);
  assert.equal(v[1].order.paymentStatus, 'verified');
  const confirm = (await inb({ type: 'order_confirm', eventId: 'sf-051-2', conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint }))[1];
  assert.equal(confirm.confirm.status, 'customer_confirmed', 'بصمة المتسوّق تصمد أمام توثيق دفع لا يغيّر شروطه');
  assert.equal(confirm.autoConfirm.status, 'confirmed', 'تحويل موثّق يمر بوابة المال للتأكيد الآلي');
  const row = await pools.adminPool.query('select payment_status, status from orders where id=$1', [o.order.id]);
  assert.deepEqual([row.rows[0].payment_status, row.rows[0].status], ['verified', 'confirmed']);
  // وسط ذلك: تغيير شرط يراه المتسوّق (العنوان) لا يزال يبطل بصمته
  const o2 = (await inb({ type: 'order', productId, qty: 1, customerName: 'عميل بصمة ٢', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'sf-051-3' }))[1];
  await pools.adminPool.query("update orders set address_details='عنوان آخر' where id=$1", [o2.order.id]);
  const c2 = (await inb({ type: 'order_confirm', eventId: 'sf-051-4', conversationId: o2.conversationId, orderId: o2.order.id, termsFingerprint: o2.order.termsFingerprint }))[1];
  assert.equal(c2.error, 'شروط الطلب تغيّرت — أعد عرض الملخص الحالي على العميل قبل تأكيده', 'تغيير شرط متسوّق يبطل البصمة');
});

test('مراجعة 26: مخزون يُستهلك بين الموافقة والتأكيد الآلي — الثاني يبقى customer_confirmed', async () => {
  const sp = (await raw('POST', `/api/tenants/${O.tenantId}/products`, { title: 'قطعة نادرة', price: 100, stock: 2 }, O.token))[1].product.id;
  const o1 = (await inb({ type: 'order', productId: sp, qty: 2, customerName: 'أول', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'stk-1' }))[1];
  const o2 = (await inb({ type: 'order', productId: sp, qty: 2, customerName: 'ثانٍ', phone: '01012345679', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'stk-2' }))[1];
  const c1 = (await inb({ type: 'order_confirm', eventId: 'stk-1c', conversationId: o1.conversationId, orderId: o1.order.id, termsFingerprint: o1.order.termsFingerprint }))[1];
  assert.equal(c1.autoConfirm.status, 'confirmed');
  const c2 = (await inb({ type: 'order_confirm', eventId: 'stk-2c', conversationId: o2.conversationId, orderId: o2.order.id, termsFingerprint: o2.order.termsFingerprint }))[1];
  assert.equal(c2.confirm.status, 'customer_confirmed');
  assert.equal(c2.autoConfirm.auto, false, 'المخزون نفد قبل التأكيد الآلي — لا بيع فوق الرصيد');
  const row = await pools.adminPool.query('select o.status, p.stock from orders o join products p on p.id=o.product_id where o.id=$1', [o2.order.id]);
  assert.equal(row.rows[0].status, 'customer_confirmed');
  assert.equal(row.rows[0].stock, 0);
});
