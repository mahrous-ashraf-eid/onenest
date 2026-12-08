import{fixtureDatabaseDir}from'./fixture-database.mjs';
// جولة 150: حدود تفويض الإغلاق المحاكى (مراجعة 149).
// يثبت: (أ) 104 مقصور على قنوات local-simulation — قناة ويبهوك حقيقية لا سكّ
// داخلي لها ولا توجيه إغلاق عليها، والموقوفة مرفوضة؛ (ب) الموافقة تُقاس على
// بصمة الشروط المعروضة فعلًا (سجل العرض) — تعديل الشروط بين العرض والموافقة
// يُتقادمها (staleTerms) ويفرض إعادة عرض، والموافقة الجديدة تمر بالبصمة الجديدة؛
// (ج) بلا سجل عرض لا تأكيد — «نعم» عامة لا تثبت موافقة على شروط لم تُعرض؛
// (د) فعل التاجر الآلي (تشغيل المساعد/العرض) لا يحسب موافقة متسوق.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5558';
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
async function scene(email, simulation) {
  const s = await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json();
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'تيشيرت قطني', price: 350, stock: 5 }, s.token)).json();
  const ch = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'قناة', simulation }, s.token)).json();
  const endpoint = `/api/channels/${ch.channel.id}/inbound`;
  const headers = { 'x-channel-key': ch.secret };
  const pid = prod.product?.id || prod.id;
  // 106: قنوات المحاكاة تُغذَّى من الباب المحلي الموسوم فقط؛ الحقيقية عبر ويبهوكها
  const turn = (body) => simulation
    ? post(`/api/tenants/${s.tenantId}/channels/${ch.channel.id}/simulate-inbound`, { customerName: 'عميل', body, eventId: 'r150-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_1', sender: 'wa_1' }, s.token)
    : post(endpoint, { customerName: 'عميل', body, eventId: 'r150-' + (++ev) + '-' + Math.random(), externalParticipant: 'wa_1', sender: 'wa_1' }, null, headers);
  const convId = async () => (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json()).conversations[0].id;
  const assist = async (cid) => (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/sales-assist`, {}, s.token)).json();
  const order = async () => (await pools.adminPool.query('select id, status, unit_price::float8 up, total::float8 t, terms_fingerprint fp from orders where tenant_id = $1 order by created_at desc limit 1', [s.tenantId])).rows[0];
  const presentations = async (orderId) => (await pools.adminPool.query('select terms_fingerprint fp, total::float8 t, adapter, shopper_handle from channel_terms_presentations where tenant_id = $1 and order_id = $2 order by created_at', [s.tenantId, orderId])).rows;
  return { s, ch, endpoint, headers, pid, turn, convId, assist, order, presentations };
}
const fillQuote = async ({ turn, convId, assist }) => {
  await turn('عايز تيشيرت قطني ×2');
  const cid = await convId();
  await assist(cid);
  await turn('اسمي محمود والدفع كاش عند الاستلام');
  await turn('رقمي 01055556666');
  await turn('العنوان: شارع التحرير 12، الدقي، الدور الثالث، محافظة القاهرة');
  await assist(cid);
  return cid;
};

test('(أ) قناة ويبهوك حقيقية: لا سكّ داخلي ولا توجيه إغلاق رغم اكتمال الحقول والتأكيد', async () => {
  const sc = await scene(`r150a-${Math.random()}@x.com`, false);
  assert.equal(sc.ch.channel.kind, 'webhook-inbound');
  const cid = await fillQuote(sc);
  await sc.turn('تمام، أكد الطلب');
  const a = await sc.assist(cid);
  assert.equal(a.closing?.stage, 'not_simulation_channel', JSON.stringify(a.closing));
  assert.equal((await pools.adminPool.query('select count(*) n from orders where tenant_id = $1', [sc.s.tenantId])).rows[0].n, '0', 'لا أوردر على قناة غير موسومة محاكاة');
  const direct = await repo.channelInboundInternal(sc.s.tenantId, sc.ch.channel.id, { type: 'message', body: 'x', eventId: 'r150-direct' });
  assert.equal(direct.error, 401, 'الإصدار الداخلي يرفض القناة الحقيقية');
  // قناة محاكاة موقوفة: مرفوضة لحظيًا مثل المفتاح المسروق
  const sim = await (await post(`/api/tenants/${sc.s.tenantId}/channels`, { name: 'محاكاة', simulation: true }, sc.s.token)).json();
  assert.equal(sim.channel.kind, 'local-simulation', 'التاجر يوسم التركيبة صراحة');
  await post(`/api/tenants/${sc.s.tenantId}/channels/${sim.channel.id}/revoke`, {}, sc.s.token);
  const revoked = await repo.channelInboundInternal(sc.s.tenantId, sim.channel.id, { type: 'message', body: 'x', eventId: 'r150-rev' });
  assert.equal(revoked.error, 401, 'الموقوفة مرفوضة');
});

test('(ب+د) تعديل الشروط بعد العرض يُتقادم الموافقة: إعادة عرض ثم موافقة جديدة على الشروط الجديدة', async () => {
  const sc = await scene(`r150b-${Math.random()}@x.com`, true);
  const cid = await fillQuote(sc);
  await sc.turn('تمام، أكد الطلب');
  const a1 = await sc.assist(cid);
  assert.equal(a1.closing?.stage, 'order_created');
  const o1 = await sc.order();
  let pres = await sc.presentations(o1.id);
  assert.equal(pres.length, 1, 'عرض واحد مسجل عند الإنشاء');
  assert.equal(pres[0].fp, o1.fp, 'البصمة المعروضة = بصمة الأوردر لحظة العرض');
  assert.equal(pres[0].t, o1.t, 'الإجمالي المعروض مسجل');
  assert.equal(pres[0].adapter, 'mock-adapter', 'موسوم محاكاة');
  assert.equal(pres[0].shopper_handle, 'wa_1', 'مربوط بمتسوق المحادثة');

  // (د) إعادة تشغيل المساعد بلا رسالة متسوق جديدة: لا تأكيد — فعل آلي لا يحسب موافقة
  const aNoop = await sc.assist(cid);
  assert.equal(aNoop.closing?.stage, 'awaiting_terms_confirm');
  assert.equal((await sc.order()).status, 'summary');

  // التاجر يعدّل الشروط (عنوان) بعد العرض — البصمة تتغير عبر مشغل القاعدة
  await pools.adminPool.query("update orders set address_details = 'شارع آخر 5، المهندسين، الدور الأول' where id = $1", [o1.id]);
  const o2 = await sc.order();
  assert.notEqual(o2.fp, o1.fp, 'تعديل الشروط يغيّر البصمة');

  // موافقة المتسوق على الشروط القديمة (المعروضة): متقادمة — لا تأكيد، وإعادة عرض
  await sc.turn('تمام، موافق');
  const a2 = await sc.assist(cid);
  assert.equal(a2.closing?.stage, 'terms_changed_represented', JSON.stringify(a2.closing));
  assert.equal((await sc.order()).status, 'summary', 'لا تأكيد على شروط لم تُعرض');
  pres = await sc.presentations(o1.id);
  assert.equal(pres.length, 2, 'عرض ثانٍ بالشروط الجديدة');
  assert.equal(pres[1].fp, o2.fp, 'العرض الجديد يحمل البصمة الحالية');

  // موافقة جديدة أحدث من العرض الجديد: تمر بالبصمة الجديدة
  await sc.turn('تمام، موافق على الشروط الجديدة');
  const a3 = await sc.assist(cid);
  assert.equal(a3.closing?.stage, 'confirmed', JSON.stringify(a3.closing));
  assert.notEqual((await sc.order()).status, 'summary');
});

test('(ج) أوردر قناة مباشر بلا عرض مسجل: «نعم» عامة لا تؤكد — العرض أولًا ثم موافقة أحدث', async () => {
  const sc = await scene(`r150c-${Math.random()}@x.com`, true);
  // محادثة + مسودة ثم أوردر عبر حدث القناة مباشرة (تركيبة عبر القلب القائم) —
  // لا يمر بمحوّل المحاكاة فلا سجل عرض له
  await sc.turn('عايز تيشيرت قطني ×2');
  const cid = await sc.convId();
  const a0 = await sc.assist(cid);
  const r = await post(`/api/tenants/${sc.s.tenantId}/channels/${sc.ch.channel.id}/simulate-inbound`, {
    type: 'order', productId: sc.pid, qty: a0.quote.qty, customerName: 'عميل', phone: '01055556666',
    governorate: 'القاهرة', addressDetails: 'شارع التحرير 12، الدقي، الدور الثالث',
    conversationId: cid, sender: 'wa_1', quoteId: a0.quote.id, eventId: 'r150-direct-order-' + Math.random(),
  }, sc.s.token);
  assert.equal(r.status, 201);
  const o = await sc.order();
  assert.equal(o.status, 'summary');

  // «نعم» عامة بعد الأوردر مباشرة: لا سجل عرض — المحوّل يعرض الآن ولا يؤكد
  await sc.turn('تمام، موافق على الشروط');
  const a1 = await sc.assist(cid);
  assert.equal(a1.closing?.stage, 'awaiting_terms_confirm', JSON.stringify(a1.closing));
  assert.equal(a1.closing?.presented, true, 'العرض سُجل');
  assert.equal((await sc.order()).status, 'summary', 'لا تأكيد بلا عرض سابق');
  assert.equal((await sc.presentations(o.id)).length, 1);

  // موافقة أحدث من العرض: تؤكد
  await sc.turn('تمام، موافق');
  const a2 = await sc.assist(cid);
  assert.equal(a2.closing?.stage, 'confirmed', JSON.stringify(a2.closing));
  assert.notEqual((await sc.order()).status, 'summary');
});
