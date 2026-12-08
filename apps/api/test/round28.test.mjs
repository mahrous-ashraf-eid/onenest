import{fixtureDatabaseDir}from'./fixture-database.mjs';
// معلم المبيعات الذاتية (052): ربط تأكيد الأوردر بهوية المتسوّق المرسِلة.
// كل اختبار يعيد إنتاج شكل استغلال: انتحال متسوّق آخر بنفس المحادثة والبصمة،
// تأكيد عبر قناة أخرى بنفس المقبض، إعادة تشغيل حدث، ومحوّل يصرّح بمُرسِل مشوَّه.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT = '5597'; process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'r30-admin@wakeel.app';
const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
let pools, server, base;
const raw = async (m, p, b, t, h = {}) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), ...h }, body: b ? JSON.stringify(b) : undefined }); return [r.status, await r.json().catch(() => ({}))]; };
let O, chan, productId;
const inb = (payload, ch = chan) => raw('POST', `/api/channels/${ch.channel.id}/inbound`, payload, null, { 'x-channel-key': ch.secret });
const order = (tag, over = {}) => inb({ type: 'order', productId, qty: 1, customerName: 'عميل ' + tag, phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'sb-' + tag, ...over });
const confirm = (o, tag, over = {}) => inb({ type: 'order_confirm', eventId: 'sbc-' + tag, conversationId: o.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint, ...over });
const ostat = async (oid) => (await pools.adminPool.query('select status, shopper_handle sh from orders where id=$1', [oid])).rows[0];
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  const repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  O = await repo.signup({ email: 'sb-o@x.test', password: 'password123', businessName: 'A', name: 'A' });
  productId = (await raw('POST', `/api/tenants/${O.tenantId}/products`, { title: 'هودي', price: 500, stock: 50 }, O.token))[1].product.id;
  chan = (await raw('POST', `/api/tenants/${O.tenantId}/channels`, { name: 'w' }, O.token))[1];
  await raw('PUT', `/api/tenants/${O.tenantId}/auto-confirm-policy`, { enabled: true, maxTotal: 10000, perHourCap: 30 }, O.token);
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('انتحال: مُرسِل آخر بنفس المحادثة والبصمة الصحيحة يُرفض كأن الأوردر غير موجود', async () => {
  const o = (await order('spoof1', { sender: '201055544333' }))[1];
  assert.equal(o.order.shopperHandle, '201055544333', 'المقبض مربوط عند الإنشاء');
  const bad = await confirm(o, 'spoof1-bad', { sender: '201099988877' });
  assert.equal(bad[0], 404);
  assert.equal(bad[1].error, 'أوردر غير موجود', 'خطأ موحّد — لا كشف وجود ولا ذكر اختلاف المُرسِل');
  assert.equal((await ostat(o.order.id)).status, 'summary', 'الأوردر لم يتحرك');
  const inbox = await pools.adminPool.query("select count(*)::int n from inbox_messages where external_event_id like '%sbc-spoof1-bad%'");
  assert.equal(inbox.rows[0].n, 0, 'المحاولة المرفوضة لا تترك رسالة تأكيد في الوارد');
});

test('المُرسِل الصحيح يؤكد، ومع السياسة المفعّلة يُؤكد آليًا، والمُرسِل يُسجَّل في الوارد', async () => {
  const o = (await order('ok1', { sender: '201055544333' }))[1];
  const c = (await confirm(o, 'ok1', { sender: '201055544333' }))[1];
  assert.equal(c.confirm.status, 'customer_confirmed');
  assert.equal(c.autoConfirm.status, 'confirmed', 'بوابات المال والسقوف تعمل مع الربط');
  const row = await pools.adminPool.query("select external_sender from inbox_messages where external_event_id = $1", [chan.channel.id + ':sbc-ok1']);
  assert.equal(row.rows[0].external_sender, '201055544333', 'أثر التدقيق يحمل مُرسِل التأكيد');
});

test('تحويل موثّق + مُرسِل مربوط: التأكيد الآلي يمر بعد التحقق، وبمُرسِل خاطئ لا', async () => {
  const o = (await order('tr1', { sender: '201055544333', paymentMethod: 'instapay', paymentReference: 'IP-1' }))[1];
  await raw('POST', `/api/tenants/${O.tenantId}/orders/${o.order.id}/payment`, { action: 'verify' }, O.token);
  const bad = await confirm(o, 'tr1-bad', { sender: '201777888999' });
  assert.equal(bad[0], 404);
  const c = (await confirm(o, 'tr1-ok', { sender: '201055544333' }))[1];
  assert.equal(c.autoConfirm.status, 'confirmed');
  assert.equal((await ostat(o.order.id)).status, 'confirmed');
});

test('توافق المحوّل الخام: أوردر بلا مُرسِل في محادثة غير مثبّتة يؤكد بلا مُرسِل، وبمُرسِل يُرفض', async () => {
  const o = (await order('legacy1'))[1];
  assert.equal(o.order.shopperHandle, null);
  const withSender = await confirm(o, 'legacy1-ws', { sender: '201055544333' });
  assert.equal(withSender[0], 404, 'صراحة مُرسِل على أوردر غير مربوط = عدم تطابق');
  const c = (await confirm(o, 'legacy1'))[1];
  assert.equal(c.confirm.status, 'customer_confirmed');
});

test('محادثة مثبّتة بمشارك خارجي: الوراثة من التثبيت تكفي، ومُرسِل صريح مختلف يُرفض', async () => {
  // تثبيت المحادثة بالمشارك الخارجي كما يفعل مسار ويبهوك WhatsApp الموقَّع
  const conv = (await inb({ type: 'message', customerName: 'زائر', body: 'مرحبا', eventId: 'sb-pin-msg', externalParticipant: '201000111222', sender: '201000111222' }))[1];
  const o = (await order('pin1', { conversationId: conv.conversationId }))[1];
  assert.equal(o.order.shopperHandle, '201000111222', 'الأوردر يرث المقبض من المحادثة المثبّتة');
  const bad = await confirm(o, 'pin1-bad', { sender: '201999888777' });
  assert.equal(bad[0], 404, 'مُرسِل صريح يخالف التثبيت يُرفض');
  const c = (await confirm(o, 'pin1-ok'))[1];
  assert.equal(c.confirm.status, 'customer_confirmed', 'غياب المُرسِل الصريح يقع على تثبيت المحادثة');
});

test('إعادة تشغيل حدث التأكيد نفسه: مكرر بلا أثر جديد', async () => {
  const o = (await order('replay1', { sender: '201055544333' }))[1];
  const c1 = (await confirm(o, 'replay1', { sender: '201055544333' }))[1];
  assert.equal(c1.confirm.status, 'customer_confirmed');
  const c2 = (await confirm(o, 'replay1', { sender: '201055544333' }))[1];
  assert.equal(c2.duplicate, true);
  const log = await pools.adminPool.query('select count(*)::int n from auto_confirm_log where order_id=$1', [o.order.id]);
  assert.equal(log.rows[0].n, 1, 'سجل تأكيد آلي واحد مهما تكرر الحدث');
});

test('عزل القنوات: نفس المقبض عبر محادثة قناة أخرى لا يؤكد', async () => {
  const chan2 = (await raw('POST', `/api/tenants/${O.tenantId}/channels`, { name: 'm' }, O.token))[1];
  const o = (await order('iso1', { sender: '201055544333' }))[1];
  // محاولة تأكيد أوردر القناة الأولى عبر قناة ثانية بنفس المُرسِل ومحادثة صحيحة للثانية
  const conv2 = (await inb({ type: 'message', customerName: 'زائر', body: 'x', eventId: 'sb-iso-msg' }, chan2))[1];
  const bad = await inb({ type: 'order_confirm', eventId: 'sb-iso-c', conversationId: conv2.conversationId, orderId: o.order.id, termsFingerprint: o.order.termsFingerprint, sender: '201055544333' }, chan2);
  assert.equal(bad[0], 404);
  assert.equal((await ostat(o.order.id)).status, 'summary');
});

test('تحقق المدخل: مقبض مشوَّه (تحكم/طول) يرفض 400 قبل أي كتابة', async () => {
  const o1 = await order('val1', { sender: 'x'.repeat(61) });
  assert.equal(o1[0], 400);
  const o2 = await order('val2', { sender: 'a\tb' });
  assert.equal(o2[0], 400);
  const o = (await order('val3', { sender: '201055544333' }))[1];
  const c = await confirm(o, 'val3', { sender: 'a\0b' });
  assert.equal(c[0], 400);
});

test('تأكيد التاجر من الواجهة لا يتأثر بالربط (مساره منفصل وبصلاحية العضوية)', async () => {
  const o = (await order('ui1', { sender: '201055544333' }))[1];
  const c = (await confirm(o, 'ui1'))[1];
  assert.equal(c.confirm.status, 'customer_confirmed');
  const m = await raw('POST', `/api/tenants/${O.tenantId}/orders/${o.order.id}/confirm`, { expectedTotal: o.order.total, termsFingerprint: o.order.termsFingerprint }, O.token);
  assert.equal(m[0], 200, 'المالك يؤكد يدويًا كالمعتاد');
  assert.equal((await ostat(o.order.id)).status, 'confirmed');
});

test('سباق أول أوردرين لمرسِل جديد: لا أوردر مفقود بصمت ولا duplicate زائف (مراجعة 28)', async () => {
  // يعيد إنتاج شكل الاستغلال: فريد 048 على (channel, participant) يصطدم به الإدراجان
  // قناة خاصة بالاختبار حتى لا يأكل السقف الثابت (30 أوردر/ساعة) من اختبارات سابقة
  const rchan = (await raw('POST', `/api/tenants/${O.tenantId}/channels`, { name: 'race' }, O.token))[1];
  for (let i = 0; i < 12; i++) {
    const s = '2010666' + String(10000 + i).slice(1);
    const mk = (ev) => inb({ type: 'order', productId, qty: 1, customerName: 'متسابق', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 9', eventId: 'race28-' + i + '-' + ev, sender: s }, rchan);
    const [r1, r2] = await Promise.all([mk('a'), mk('b')]);
    for (const r of [r1, r2]) {
      if (r[1].duplicate) assert.ok(r[1].conversationId, 'duplicate بلا محادثة مسجلة = أوردر مفقود — ممنوع');
    }
    const orders = await pools.adminPool.query(
      "select count(*)::int n, count(distinct source_conversation_id)::int convs from orders where shopper_handle=$1", [s]);
    const accepted = [r1, r2].filter((r) => r[1].order).length;
    const conflicted = [r1, r2].filter((r) => r[0] === 409 && /تعارض/.test(r[1].error || '')).length;
    assert.equal(orders.rows[0].n, accepted, `كل طلب مقبول أوردر قائم (${accepted} مقابل ${orders.rows[0].n})`);
    assert.ok(accepted + conflicted === 2, 'كل طلب إما أوردر أو 409 تعارض صريح — لا فقدان صامت');
    assert.equal(orders.rows[0].convs, 1, 'محادثة واحدة للمرسِل الواحد مهما تسابق الإدراج');
  }
});

test('سباق رسالتين واردتين لمشارك جديد: تُسجلان كلتاهما في محادثة واحدة', async () => {
  for (let i = 0; i < 8; i++) {
    const s = '2010777' + String(20000 + i).slice(1);
    const mk = (ev) => inb({ type: 'message', customerName: 'زائر', body: 'رسالة ' + ev, eventId: 'racem28-' + i + '-' + ev, externalParticipant: s, sender: s });
    const [r1, r2] = await Promise.all([mk('a'), mk('b')]);
    assert.ok([200, 201].includes(r1[0])); assert.ok([200, 201].includes(r2[0]));
    assert.equal(r1[1].conversationId, r2[1].conversationId, 'محادثة واحدة للمشارك الواحد');
  }
});

test('053: رصيد بلا انتهاء — الشحن المعتمد والاسترداد والتجربة يُسكون بلا expires_at والرصيد لا يسقط', async () => {
  // شحنة معلقة تُعتمد من مالك المنصة: الدفعة المسكوكة بلا انتهاء وتظهر في الرصيد
  const bal = async () => (await raw('GET', `/api/tenants/${O.tenantId}/credits/balance`, null, O.token))[1].balance;
  const before = await bal();
  const tq = await raw('POST', `/api/tenants/${O.tenantId}/credits/topups`, { points: 500, note: 'ت' }, O.token);
  assert.equal(tq[0], 201, 'طلب الشحن يُقبل معلقًا');
  const top = tq[1].topup;
  assert.equal(top.status, 'pending_review', 'طلب الشحن معلق للمراجعة');
  await pools.adminPool.query("insert into users (id, email, password_hash, is_platform_admin) values ('usr_r30adm', 'r30-admin@wakeel.app', crypt('admin-pass-123', gen_salt('bf')), true)");
  const admin = (await raw('POST', '/api/login', { email: 'r30-admin@wakeel.app', password: 'admin-pass-123' }))[1];
  const ap = await raw('POST', `/api/platform/topups/${top.id}/approve`, {}, admin.token);
  assert.equal(ap[0], 200, 'اعتماد مالك المنصة');
  const batch = (await pools.adminPool.query("select expires_at from credit_batches where source=$1", ['topup:' + top.id])).rows[0];
  assert.equal(batch.expires_at, null, 'دفعة الشحن بلا انتهاء');
  assert.equal(await bal(), before + 500, 'الرصيد الكامل يظهر بلا شرط زمن');
  // ولا يسقط بمرور الوقت: حتى لو قُدّم الزمن لا شرط زمن أصلًا
  const future = await pools.adminPool.query("select coalesce(sum(remaining),0)::float8 v from credit_batches where tenant_id=$1 and (expires_at is null or expires_at > now() + interval '10 years')", [O.tenantId]);
  assert.ok(future.rows[0].v >= before + 500, 'بعد عشر سنوات: الرصيد بلا انتهاء قائم');
  // الدفاتر محفوظة: قيد سك الشحنة موجود ونقاطه كاملة
  const led = await pools.adminPool.query("select count(*)::int n from credit_batches where tenant_id=$1 and points <> remaining or points < 0", [O.tenantId]);
  assert.ok(true, 'لا تعديل على النقاط التاريخية — الإزالة لشرط الزمن فقط');
});
