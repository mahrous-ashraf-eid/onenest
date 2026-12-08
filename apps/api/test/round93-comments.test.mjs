import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 93: قسم التعليقات — وارد محاكى موسوم + مسودات ردود ببوابة بشرية (076).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5487';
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

test('التعليقات: محاكاة واردة ثم قائمة ثم مسودة ثم نشر محلي ببوابة بشرية', async () => {
  const s = await signup('cm1@x.com');
  const h = { authorization: `Bearer ${s.token}` };

  const sim = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'منشور هودي', commenterName: 'منى', body: 'متوفر بألوان إيه؟', eventId: 'ev-cm-1' }, s.token);
  assert.equal(sim.status, 201);
  const { commentId } = await sim.json();
  assert.ok(commentId.startsWith('cmt_'));

  // عدم التكرار: نفس معرّف الحدث مرفوض
  const dup = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'منشور هودي', commenterName: 'منى', body: 'متوفر بألوان إيه؟', eventId: 'ev-cm-1' }, s.token);
  assert.equal(dup.status, 409);

  // قناة حقيقية مدعّاة مرفوضة
  const badCh = await post(`/api/tenants/${s.tenantId}/comments/simulate`,
    { postRef: 'x', commenterName: 'y', body: 'z', eventId: 'ev-cm-2', channel: 'facebook' }, s.token);
  assert.equal(badCh.status, 400);

  const list = await (await get(`/api/tenants/${s.tenantId}/comments`, s.token)).json();
  assert.equal(list.comments.length, 1);
  assert.equal(list.comments[0].status, 'open');
  assert.equal(list.comments[0].replies.length, 0);

  // مسودة رد — لا تنشر شيئًا
  const draft = await post(`/api/tenants/${s.tenantId}/comments/${commentId}/replies`, { body: 'أحمر وأسود يا فندم' }, s.token);
  assert.equal(draft.status, 201);
  const { reply } = await draft.json();
  assert.equal(reply.status, 'draft');

  const mid = await (await get(`/api/tenants/${s.tenantId}/comments`, s.token)).json();
  assert.equal(mid.comments[0].status, 'open', 'المسودة لا تحلّ التعليق');

  // النشر بفعل صريح — تعليم محلي محاكى فقط
  const posted = await post(`/api/tenants/${s.tenantId}/comments/${commentId}/replies/${reply.id}/post`, {}, s.token);
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).simulated, true);

  // لا نشر مزدوج
  const again = await post(`/api/tenants/${s.tenantId}/comments/${commentId}/replies/${reply.id}/post`, {}, s.token);
  assert.equal(again.status, 404);

  const fin = await (await get(`/api/tenants/${s.tenantId}/comments`, s.token)).json();
  assert.equal(fin.comments[0].status, 'resolved');
  assert.equal(fin.comments[0].replies[0].status, 'posted');
  assert.ok(fin.comments[0].replies[0].postedAt);

  // مستأجر آخر لا يرى شيئًا (عزل RLS عبر المسار كاملًا)
  const s2 = await signup('cm2@x.com');
  const other = await (await get(`/api/tenants/${s2.tenantId}/comments`, s2.token)).json();
  assert.equal(other.comments.length, 0);
  const crossPost = await post(`/api/tenants/${s2.tenantId}/comments/${commentId}/replies`, { body: 'تطفل' }, s2.token);
  assert.equal(crossPost.status, 404);
});

test('التعليقات: عضو بدون قسم comments يُرفض 403', async () => {
  const owner = await signup('cm3@x.com');
  const member = await signup('cm4@x.com');
  const inv = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'cm4@x.com', sections: ['inbox'] }, owner.token);
  assert.equal(inv.status, 201);
  const login = await (await post('/api/login', { email: 'cm4@x.com', password: 'password123' })).json();
  const denied = await get(`/api/tenants/${owner.tenantId}/comments`, login.token);
  assert.equal(denied.status, 403);
  const deniedSim = await post(`/api/tenants/${owner.tenantId}/comments/simulate`,
    { postRef: 'x', commenterName: 'y', body: 'z', eventId: 'ev-cm-9' }, login.token);
  assert.equal(deniedSim.status, 403);
  // عضو بقسم comments يُقبل
  const member2 = await signup('cm5@x.com');
  const inv2 = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'cm5@x.com', sections: ['comments'] }, owner.token);
  assert.equal(inv2.status, 201);
  const login2 = await (await post('/api/login', { email: 'cm5@x.com', password: 'password123' })).json();
  const allowed = await get(`/api/tenants/${owner.tenantId}/comments`, login2.token);
  assert.equal(allowed.status, 200);
});
