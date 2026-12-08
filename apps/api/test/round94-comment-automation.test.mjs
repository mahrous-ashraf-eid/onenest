import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 94: أتمتة مسودات ردود الكومنتات (077) — إدارة بقسم automation،
// تنفيذ يفحص صلاحية منشئ القاعدة الحالية على comments، ولا نشر آلي أبدًا.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5489';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email, businessName = 'متجر') =>
  (await (await post('/api/signup', { email, password: 'password123', businessName })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('قاعدة كومنتات تولّد مسودة آلية على تعليق مطابق والتعليق يبقى مفتوحًا', async () => {
  const s = await signup('ca1@x.com');
  const add = await post(`/api/tenants/${s.tenantId}/automation/rules`,
    { name: 'رد الألوان', matchText: 'ألوان', replyTemplate: 'أهلاً! الألوان المتاحة في الوصف يا فندم', scope: 'comments' }, s.token);
  assert.equal(add.status, 201);
  const { rule, note } = await add.json();
  assert.equal(rule.scope, 'comments');
  assert.match(note, /مسودة/);

  // تعليق مطابق يُشعِل القاعدة: مسودة auto=true، والتعليق يبقى open (النشر فعل بشري)
  const sim = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'منشور هودي', commenterName: 'منى', body: 'متوفر بأي ألوان؟', eventId: 'ev-ca-1' }, s.token);
  assert.equal(sim.status, 201);
  const simBody = await sim.json();
  assert.equal(simBody.autoDrafts, 1);

  const list = await (await get(`/api/tenants/${s.tenantId}/comments`, s.token)).json();
  assert.equal(list.comments.length, 1);
  assert.equal(list.comments[0].status, 'open', 'المسودة الآلية لا تحلّ التعليق');
  assert.equal(list.comments[0].replies.length, 1);
  assert.equal(list.comments[0].replies[0].status, 'draft');
  assert.equal(list.comments[0].replies[0].auto, true);

  // نفس التعليق لا يُشعِل القاعدة مرة ثانية (مركّب rule_id×comment_id)
  const rules = await (await get(`/api/tenants/${s.tenantId}/automation/rules`, s.token)).json();
  assert.equal(rules.rules.find((r) => r.id === rule.id).fireCount, 1);

  // تعليق غير مطابق لا يُشعِل شيئًا
  const sim2 = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'منشور هودي', commenterName: 'سارة', body: 'الشحن بكم؟', eventId: 'ev-ca-2' }, s.token);
  assert.equal((await sim2.json()).autoDrafts, 0);
});

test('فقدان منشئ القاعدة قسمَ comments يوقف الإطلاق بلا تسجيل إطلاق (لا تصعيد)', async () => {
  const owner = await signup('ca2@x.com');
  await signup('ca3@x.com');
  const inv = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'ca3@x.com', sections: ['automation', 'comments'] }, owner.token);
  assert.equal(inv.status, 201);
  const login = await (await post('/api/login', { email: 'ca3@x.com', password: 'password123' })).json();

  // العضو يملك إدارة القواعد (automation) ويملك comments حاليًا — قاعدته تُشعَل
  const add = await post(`/api/tenants/${owner.tenantId}/automation/rules`,
    { name: 'رد السعر', matchText: 'بكام', replyTemplate: 'السعر في المنشور يا فندم', scope: 'comments' }, login.token);
  assert.equal(add.status, 201);
  const { rule } = await add.json();
  const sim = await post(`/api/tenants/${owner.tenantId}/comments/simulate`,
    { postRef: 'p', commenterName: 'أحمد', body: 'ده بكام؟', eventId: 'ev-ca-3' }, owner.token);
  assert.equal((await sim.json()).autoDrafts, 1);

  // المالك يسحب قسم comments من العضو (يُبقي automation): إدارة القاعدة مسموحة، التنفيذ يقفل
  await pools.adminPool.query(
    `update memberships set sections = array['automation'] where tenant_id = $1 and user_id = (select id from users where email = 'ca3@x.com')`,
    [owner.tenantId]);
  const sim2 = await post(`/api/tenants/${owner.tenantId}/comments/simulate`,
    { postRef: 'p', commenterName: 'خالد', body: 'والبنطلون بكام؟', eventId: 'ev-ca-4' }, owner.token);
  const sim2Body = await sim2.json();
  assert.equal(sim2Body.autoDrafts, 0, 'لا إطلاق بعد فقدان المنشئ قسم comments');
  const rules2 = await (await get(`/api/tenants/${owner.tenantId}/automation/rules`, owner.token)).json();
  assert.equal(rules2.rules.find((r) => r.id === rule.id).fireCount, 1, 'لا يُسجَّل إطلاق للقاعدة الموقوفة');
  const list = await (await get(`/api/tenants/${owner.tenantId}/comments`, owner.token)).json();
  const c2 = list.comments.find((c) => c.commenterName === 'خالد');
  assert.equal(c2.replies.length, 0, 'لا مسودة آلية خلفية');
});

test('قواعد inbox لا تتأثر بمرشح النطاق وقاعدة مستأجر آخر لا تُشعَل هنا', async () => {
  const s = await signup('ca4@x.com');
  // قاعدة inbox تقليدية (الافتراضي) تبقى بنطاقها
  const addInbox = await post(`/api/tenants/${s.tenantId}/automation/rules`,
    { name: 'قالب سعر', matchText: 'السعر', replyTemplate: 'السعر ثابت', }, s.token);
  assert.equal(addInbox.status, 201);
  assert.equal((await addInbox.json()).rule.scope, 'inbox');
  // نطاق غير معروف مرفوض
  const bad = await post(`/api/tenants/${s.tenantId}/automation/rules`,
    { name: 'x', matchText: 'y', replyTemplate: 'z', scope: 'ads' }, s.token);
  assert.equal(bad.status, 400);

  // تعليق مطابق لقاعدة inbox لا يولّد مسودة كومنتات (نطاق منفصل)
  const sim = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'p', commenterName: 'ليلى', body: 'السعر كام؟', eventId: 'ev-ca-5' }, s.token);
  assert.equal((await sim.json()).autoDrafts, 0);

  // قاعدة كومنتات لمستأجر آخر لا تُشعَل على تعليقات هذا المستأجر (عزل RLS)
  const other = await signup('ca5@x.com');
  await post(`/api/tenants/${other.tenantId}/automation/rules`,
    { name: 'رد', matchText: 'السعر', replyTemplate: 'قالب', scope: 'comments' }, other.token);
  const sim3 = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'p', commenterName: 'هبة', body: 'السعر لو سمحت', eventId: 'ev-ca-6' }, s.token);
  assert.equal((await sim3.json()).autoDrafts, 0);

  // الإيقاف يمنع الإطلاق
  const addC = await post(`/api/tenants/${s.tenantId}/automation/rules`,
    { name: 'رد كومنت', matchText: 'خصم', replyTemplate: 'مفيش خصم حاليًا', scope: 'comments' }, s.token);
  const { rule: cr } = await addC.json();
  const off = await post(`/api/tenants/${s.tenantId}/automation/rules/${cr.id}`, { enabled: false }, s.token);
  assert.equal(off.status, 200);
  const sim4 = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'p', commenterName: 'رنا', body: 'في خصم؟', eventId: 'ev-ca-7' }, s.token);
  assert.equal((await sim4.json()).autoDrafts, 0);
});

test('إدارة القواعد محمية بقسم automation: عضو بلا القسم يُرفض 403', async () => {
  const owner = await signup('ca6@x.com');
  await signup('ca7@x.com');
  const inv = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'ca7@x.com', sections: ['comments'] }, owner.token);
  assert.equal(inv.status, 201);
  const login = await (await post('/api/login', { email: 'ca7@x.com', password: 'password123' })).json();
  const deniedAdd = await post(`/api/tenants/${owner.tenantId}/automation/rules`,
    { name: 'x', matchText: 'y', replyTemplate: 'z', scope: 'comments' }, login.token);
  assert.equal(deniedAdd.status, 403);
  const deniedList = await get(`/api/tenants/${owner.tenantId}/automation/rules`, login.token);
  assert.equal(deniedList.status, 403);
});

test('قائمة التعليقات تفصح عن التقصيص بعد أحدث ٥٠', async () => {
  const s = await signup('ca8@x.com');
  for (let i = 0; i < 55; i++) {
    const r = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
      { postRef: 'p', commenterName: `زائر${i}`, body: `سؤال ${i}`, eventId: `ev-ca8-${i}` }, s.token);
    assert.equal(r.status, 201);
  }
  const list = await (await get(`/api/tenants/${s.tenantId}/comments`, s.token)).json();
  assert.equal(list.comments.length, 50);
  assert.equal(list.truncated, true);
  const small = await signup('ca9@x.com');
  const smallList = await (await get(`/api/tenants/${small.tenantId}/comments`, small.token)).json();
  assert.equal(smallList.truncated, false);
});
