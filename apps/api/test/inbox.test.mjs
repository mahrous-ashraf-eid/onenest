import{fixtureDatabaseDir}from'./fixture-database.mjs';
// صندوق الوارد المحاكى + سلامة: عدم تكرار الأحداث، صلاحيات الأقسام، اقتراح mock موسوم،
// عدم الثقة في x-forwarded-for افتراضيًا، واسترداد الخصم عند فشل المزود.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5446';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('حدث وارد محاكى: إنشاء محادثة ورسالة، وتكرار التسليم لا يكرر الرسالة', async () => {
  const s = await signup('inbox@x.com');
  const r1 = await (await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'منى', body: 'الهودي بكام؟', eventId: 'evt-1' }, s.token)).json();
  assert.equal(r1.simulated, true, 'موسوم كمحاكاة صراحة');
  const r2 = await (await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'منى', body: 'الهودي بكام؟', eventId: 'evt-1' }, s.token)).json();
  assert.equal(r2.duplicate, true, 'نفس معرّف الحدث لا يكرر الرسالة');
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations.length, 1);
  assert.equal(convs.conversations[0].messageCount, 1, 'رسالة واحدة رغم تسليم الحدث مرتين');
  // قناة غير محاكاة مرفوضة — لا ادعاء تكامل حقيقي
  assert.equal((await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'x', body: 'y', eventId: 'e9', channel: 'messenger' }, s.token)).status, 400);
});

test('الاقتراح mock موسوم ومُغذى ببيانات المتجر الحقيقية، ولا قناة إرسال صادر', async () => {
  const s = await signup('suggest@x.com');
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي شتوي', price: 500, stock: 4 }, s.token);
  await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'كريم', body: 'هودي شتوي متوفر؟', eventId: 'evt-2' }, s.token);
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  const cid = convs.conversations[0].id;
  const sug = await (await post(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/suggest`, {}, s.token)).json();
  assert.equal(sug.suggestion.mock, true, 'موسوم mock');
  assert.ok(sug.suggestion.text.includes('هودي شتوي'), 'مُغذى بمنتج المتجر الحقيقي');
  assert.ok(sug.suggestion.text.includes('500'), 'يحمل السعر الحقيقي من القاعدة');
  // الاقتراح محفوظ على الرسالة كمرجع داخلي
  const msgs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/messages`, s.token)).json();
  assert.equal(msgs.messages[0].suggestionMock, true);
  // لا مسار إرسال صادر أصلًا
  assert.equal((await post(`/api/tenants/${s.tenantId}/inbox/conversations/${cid}/send`, { body: 'x' }, s.token)).status, 404);
});

test('صلاحيات القسم: عضو بلا قسم inbox يُرفض على كل مسارات الوارد', async () => {
  const owner = await signup('own-in@x.com');
  const member = await signup('mem-in@x.com');
  await post(`/api/tenants/${owner.tenantId}/members`, { email: 'mem-in@x.com', sections: ['products'] }, owner.token);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/inbox/conversations`, member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/inbox/simulate`, { customerName: 'x', body: 'y', eventId: 'e3' }, member.token)).status, 403);
  // ومستأجر آخر لا يرى شيئًا (404 عبر الحدود)
  const other = await signup('other-in@x.com');
  const convs = await (await get(`/api/tenants/${owner.tenantId}/inbox/conversations`, owner.token)).json();
  const cid = convs.conversations[0]?.id || 'cnv_none';
  assert.equal((await get(`/api/tenants/${owner.tenantId}/inbox/conversations`, other.token)).status, 404);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/inbox/conversations/${cid}/messages`, other.token)).status, 404);
});

test('x-forwarded-for لا يُوثق افتراضيًا: ترويسات مزوّرة مختلفة لا تفتح حصصًا جديدة', async () => {
  // تطبيق بحد منخفض وبلا trustProxy — نفس السوكت رغم ترويسات مختلفة
  const app2 = createApp(new Repo(pools), { rateLimitMax: 3 });
  await new Promise((r) => app2.listen(0, r));
  const b2 = `http://127.0.0.1:${app2.address().port}`;
  let last;
  for (let i = 0; i < 4; i++) {
    last = await fetch(b2 + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i + 1}` }, body: JSON.stringify({ email: 'nope@x.com', password: 'x'.repeat(9) }) });
  }
  assert.equal(last.status, 429, 'التزوير المتكرر للترويسة لا يتجاوز حد المعدل');
  app2.closeAllConnections?.(); app2.close();
});

test('فشل المزود بعد الخصم: استرداد آلي كامل بلا تكرار، والنجاح اللاحق نظيف', async () => {
  const s = await signup('refund@x.com');
  const bal0 = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  process.env.AI_PROVIDER = 'failing-mock'; process.env.ALLOW_FAILING_MOCK = '1';
  try {
    const bad = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 500, idempotencyKey: 'cap-fail-1' }, s.token);
    assert.equal(bad.status, 502);
    assert.equal((await bad.json()).refunded, true, 'الاسترداد حدث');
    const bal1 = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
    assert.equal(bal1, bal0, 'الرصيد عاد كاملًا بعد الفشل');
    // إعادة نداء عملية فشلت واستُردت بنفس مفتاحها: 409 — لا نجاح غير مدفوع ولا حركة رصيد
    const again = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 500, idempotencyKey: 'cap-fail-1' }, s.token);
    assert.equal(again.status, 409, 'المفتاح المسترد ميت — المحاولة الجديدة تحتاج مفتاحًا جديدًا');
    const bal2 = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
    assert.equal(bal2, bal0, 'لا حركة رصيد من إعادة بنفس المفتاح');
  } finally {
    delete process.env.AI_PROVIDER; delete process.env.ALLOW_FAILING_MOCK;
  }
  // مزود فاشل بدون كلمة السر الصريحة لا يعمل — وحتى فشل التهيئة يسترد الخصم
  process.env.AI_PROVIDER = 'failing-mock';
  try {
    const blocked = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 500, idempotencyKey: 'cap-fail-2' }, s.token);
    assert.equal(blocked.status, 502, 'تهيئة مزود غير مهيأ تفشل بأمان');
    assert.equal((await blocked.json()).refunded, true, 'الخصم استُرد حتى عند فشل التهيئة');
    const balMid = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
    assert.equal(balMid, bal0, 'لا تسريب رصيد من فشل التهيئة');
  } finally { delete process.env.AI_PROVIDER; }
  // النجاح بعد إصلاح المزود يخصم مرة واحدة فقط
  const ok = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 500, idempotencyKey: 'cap-ok-1' }, s.token);
  assert.equal(ok.status, 200);
  const bal3 = (await (await get(`/api/tenants/${s.tenantId}/credits/balance`, s.token)).json()).balance;
  assert.equal(bal3, Math.round((bal0 - 0.2) * 100) / 100, 'خصم واحد نظيف بعد التعافي');
});
