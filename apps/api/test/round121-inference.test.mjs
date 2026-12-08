import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 121: تنسيق الاستدلال (P1) — فعل منظم مُتحقق فوق واجهة المزود: عقد + ربط كتالوج
// + حراسة نصية + خصم assistant-reply بمفتاح حتمي + استرداد عند فشل المزود/العقد.
// لا إرسال ولا خصم مخزون ولا أوردر/حجز من هذا المسار — مسودة داخلية موسومة فقط.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5517';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.ALLOW_FAILING_MOCK = '1';

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, n = 0;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });
beforeEach(() => { process.env.AI_PROVIDER = 'mock'; });

async function scene({ body = 'عايز قميص ×2', withService = false } = {}) {
  const s = await repo.signup({ email: `inf${++n}@x.test`, password: 'test-only-password', businessName: 'Shop' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const p1 = await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const p2 = await repo.addProduct(user, s.tenantId, { title: 'فستان', price: 250, stock: 0 });
  let p3 = null;
  if (withService) p3 = await repo.addProduct(user, s.tenantId, { title: 'كشف', price: 200, stock: 0, kind: 'service', durationMinutes: 30 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body, eventId: 'synthetic-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  return { s, user, p1, p2, p3, inbound };
}

const infer = async (sc) => { const res = await post(`/api/tenants/${sc.s.tenantId}/inbox/conversations/${sc.inbound.conversationId}/infer`, {}, sc.s.token); return { status: res.status, ...(await res.json()) }; };

test('منتج متوفر مذكور بكمية: quote_draft بسعر القاعدة وكمية مفكوكة، mock موسوم، وخصم واحد', async () => {
  const sc = await scene();
  const before_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.equal(r.run.action, 'quote_draft');
  assert.equal(r.run.mock, true);
  assert.equal(r.run.payload.productId, sc.p1.product.id);
  assert.equal(r.run.payload.qty, 2);
  assert.equal(r.run.payload.unitPrice, 100, 'السعر من القاعدة لا من المزود');
  assert.ok(r.run.replyText.includes('100 جنيه'), 'نص الرد يذكر السعر الموثق');
  assert.equal(r.run.guardResult, null);
  const after_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  assert.equal(Math.round((before_ - after_) * 100) / 100, 0.15, 'خصم assistant-reply مرة واحدة');
  const listed = await get(`/api/tenants/${sc.s.tenantId}/inbox/conversations/${sc.inbound.conversationId}/inference-runs`, sc.s.token).then((r2) => r2.json());
  assert.equal(listed.runs.length, 1);
  assert.equal(listed.runs[0].action, 'quote_draft');
});

test('إعادة التشغيل على نفس الرسالة الزناد: replayed بلا خصم مضاعف ونفس المسودة', async () => {
  const sc = await scene();
  const r1 = await infer(sc);
  const after1 = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r2 = await infer(sc);
  assert.equal(r2.replayed, true, JSON.stringify(r2));
  assert.equal(r2.run.id, r1.run.id);
  const after2 = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  assert.equal(after1, after2, 'لا خصم مضاعف');
});

test('منتج نافد: reply صادق بعدم التوفر، لا عرض سعر', async () => {
  const sc = await scene({ body: 'عايز فستان' });
  const r = await infer(sc);
  assert.equal(r.run.action, 'reply');
  assert.ok(r.run.replyText.includes('غير متوفر'));
  assert.ok(!r.run.payload.productId, 'لا quote_draft لنافد');
});

test('سؤال أسعار عام: reply بقائمة أسعار من الكتالوج', async () => {
  const sc = await scene({ body: 'بكام الحاجات عندكم؟' });
  const r = await infer(sc);
  assert.equal(r.run.action, 'reply');
  assert.ok(r.run.replyText.includes('قميص'), JSON.stringify(r.run));
});

test('خدمة مذكورة: booking_offer بلا مفردات مخزون بضائع', async () => {
  const sc = await scene({ body: 'عايز أحجز كشف', withService: true });
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.equal(r.run.action, 'booking_offer');
  assert.equal(r.run.payload.productId, sc.p3.product.id);
  assert.ok(!/متوفر|مخزون/.test(r.run.replyText), 'لا مفردات مخزون على خدمة');
});

test('حارس يرفض سعرًا غير موثق: escalate بلا نص مسودة، guard_result مسجل، الخصم قائم', async () => {
  process.env.AI_PROVIDER = 'badprice-fixture';
  const sc = await scene();
  const before_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.equal(r.run.action, 'escalate');
  assert.equal(r.run.replyText, null, 'نص مرفوض لا يُعرض ولا يُحفظ');
  assert.equal(r.run.guardResult, 'draft_unverified_price');
  const after_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  assert.equal(Math.round((before_ - after_) * 100) / 100, 0.15, 'الاستدلال تم — الخصم قائم رغم الرفض');
  const row = (await pools.adminPool.query('select reply_text, guard_result, action from inference_runs where tenant_id=$1', [sc.s.tenantId])).rows[0];
  assert.equal(row.reply_text, null);
  assert.equal(row.guard_result, 'draft_unverified_price');
  assert.equal(row.action, 'escalate');
});

test('مزود بلا JSON صالح: فشل عقد ⇒ 502 واسترداد كامل', async () => {
  process.env.AI_PROVIDER = 'malformed-fixture';
  const sc = await scene();
  const before_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r = await infer(sc);
  assert.equal(r.status, 502, JSON.stringify(r));
  assert.equal(r.refunded, true);
  const after_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  assert.equal(before_, after_, 'الرصيد مسترد كاملًا');
  const cnt = (await pools.adminPool.query('select count(*)::int c from inference_runs where tenant_id=$1', [sc.s.tenantId])).rows[0].c;
  assert.equal(cnt, 0, 'لا مسودة من عقد مكسور');
});

test('quote_draft لمنتج غير موجود: فشل عقد ⇒ 502 واسترداد كامل', async () => {
  process.env.AI_PROVIDER = 'wrongprod-fixture';
  const sc = await scene();
  const before_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r = await infer(sc);
  assert.equal(r.status, 502, JSON.stringify(r));
  assert.equal(r.refunded, true);
  assert.equal((await repo.balance(sc.user, sc.s.tenantId)).balance, before_);
});

test('مزود فاشل: 502 واسترداد كامل (نمط الكابشن نفسه)', async () => {
  process.env.AI_PROVIDER = 'failing-mock';
  const sc = await scene();
  const before_ = (await repo.balance(sc.user, sc.s.tenantId)).balance;
  const r = await infer(sc);
  assert.equal(r.status, 502);
  assert.equal(r.refunded, true);
  assert.equal((await repo.balance(sc.user, sc.s.tenantId)).balance, before_);
});

test('الخصوصية: السياق الفعلي المرسل للمزود محجوب الهاتف', async () => {
  process.env.AI_PROVIDER = 'capture-fixture';
  const sc = await scene({ body: 'محتاج قميص، رقمي 01012345678' });
  const { CaptureProvider } = await import('../src/providers/ai.mjs');
  CaptureProvider.lastUser = null;
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.ok(CaptureProvider.lastUser, 'المزود استلم سياقًا');
  assert.ok(!CaptureProvider.lastUser.includes('01012345678'), 'الهاتف الخام لم يصل المزود');
  assert.ok(CaptureProvider.lastUser.includes('[رقم محجوب]'), 'علامة الحجب موجودة');
  assert.ok(CaptureProvider.lastUser.includes('قميص'), 'المحتوى الموضوعي يمر');
});

test('الخصوصية (تحقق مباشر): assembleSalesContext يحجب الهاتف والعنوان', async () => {
  const { assembleSalesContext } = await import('../src/inference.mjs');
  const ctx = assembleSalesContext({
    history: [{ direction: 'inbound', body: 'عايز قميص ورقمي 01012345678' }, { direction: 'inbound', body: 'وعنواني شارع التحرير ٥' }],
    catalog: [{ id: 'p1', title: 'قميص', price: 100, stock: 5, kind: 'goods' }],
    customerName: 'اختبار' });
  assert.ok(!ctx.includes('01012345678'), 'الهاتف الخام محجوب');
  assert.ok(ctx.includes('[رقم محجوب]'), 'علامة حجب الرقم موجودة');
  assert.ok(!ctx.includes('شارع التحرير'), 'سطر العنوان محجوب كاملًا');
  assert.ok(!ctx.includes(': 5ج') && !ctx.includes('مخزون'), 'لا أرقام مخزون داخلية في السياق');
  assert.ok(ctx.includes('قميص: 100ج، متوفر'), 'الكتالوج بالتوفر المنطقي فقط');
});

test('لا أثر خارجي: لا رسائل جديدة ولا إرسال بعد الاستدلال', async () => {
  const sc = await scene();
  const before_ = (await pools.adminPool.query('select count(*)::int c from inbox_messages where tenant_id=$1', [sc.s.tenantId])).rows[0].c;
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  const after_ = (await pools.adminPool.query('select count(*)::int c from inbox_messages where tenant_id=$1', [sc.s.tenantId])).rows[0].c;
  assert.equal(before_, after_, 'لا رسالة صادرة أو ملاحظة أُنشئت');
});

test('عزل المستأجرين: مستأجر ثانٍ لا يقرأ تشغيلات غيره ولا يشغّل على محادثته', async () => {
  const sc = await scene();
  const r = await infer(sc);
  assert.equal(r.error, undefined, JSON.stringify(r));
  const s2 = await repo.signup({ email: `infother${++n}@x.test`, password: 'test-only-password', businessName: 'Other' });
  const list = await get(`/api/tenants/${s2.tenantId}/inbox/conversations/${sc.inbound.conversationId}/inference-runs`, s2.token).then((x) => x.json());
  assert.equal(list.runs?.length ?? 0, 0, 'لا قراءة عبر المستأجرين');
  const infRes = await post(`/api/tenants/${s2.tenantId}/inbox/conversations/${sc.inbound.conversationId}/infer`, {}, s2.token);
  assert.equal(infRes.status, 404, 'محادثة غيره غير موجودة له');
  const inf = await infRes.json();
  assert.ok(!inf.run, 'لا تشغيلة على محادثة مستأجر آخر');
});

test('مراجعة 121 (إصلاح): استرداد العملية أثناء الاستدلال — المسودة تُهمل ولا تبقى معروضة', async () => {
  process.env.AI_PROVIDER = 'settling-fixture';
  const sc = await scene();
  const { SettlingProvider } = await import('../src/providers/ai.mjs');
  const { refundKey } = await import('../src/repo.mjs');
  // التسوية بالاسترداد في منتصف التوليد (إعادة إنتاج حالة المراجع)
  SettlingProvider.onCall = async () => {
    const msg = (await pools.adminPool.query(
      `select m.id from inbox_messages m where m.conversation_id=$1 and m.direction='inbound' order by m.created_at desc limit 1`,
      [sc.inbound.conversationId])).rows[0];
    const key = `infer:${sc.inbound.conversationId}:${msg.id}`;
    const back = await repo.refund(sc.s.tenantId, { idempotencyKey: refundKey(key), refundOf: key }, null,
      { userId: sc.user.id, tenantSig: sc.user.tenantSig, sessionHash: sc.user._sessionHash });
    assert.equal(back.error, undefined, JSON.stringify(back));
  };
  try {
    const r = await infer(sc);
    assert.equal(r.status, 409, JSON.stringify(r));
  } finally { SettlingProvider.onCall = null; }
  // السجل باقٍ للتدقيق لكنه موسوم غير قابل للتسليم وبلا نص مسودة
  const listed = await get(`/api/tenants/${sc.s.tenantId}/inbox/conversations/${sc.inbound.conversationId}/inference-runs`, sc.s.token).then((x) => x.json());
  assert.equal(listed.runs.length, 1);
  assert.equal(listed.runs[0].deliverable, false, 'موسوم غير قابل للتسليم');
  assert.equal(listed.runs[0].replyText, null, 'لا نص مسودة معروض');
  const row = (await pools.adminPool.query('select deliverable, reply_text from inference_runs where tenant_id=$1', [sc.s.tenantId])).rows[0];
  assert.equal(row.deliverable, false);
  assert.equal(row.reply_text, null);
});
