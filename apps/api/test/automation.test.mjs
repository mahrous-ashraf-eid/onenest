import{fixtureDatabaseDir}from'./fixture-database.mjs';
// أتمتة قواعد الردود: إطلاق مرة واحدة لكل قاعدة×رسالة، قالب mock موسوم بلا إرسال، صلاحيات.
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
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('قاعدة تطابق رسالة واردة محاكاة → اقتراح mock موسوم، وبلا مطابقة لا إطلاق', async () => {
  const s = await signup('auto1@x.com');
  await post(`/api/tenants/${s.tenantId}/automation/rules`, { name: 'سؤال سعر', matchText: 'بكام', replyTemplate: 'أهلًا {customer}! الأسعار على الصفحة والدفع عند الاستلام.' }, s.token);
  const hit = await (await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'ليلى', body: 'الكاب بكام؟', eventId: 'a1' }, s.token)).json();
  assert.equal(hit.automationFired.length, 1, 'القاعدة أُطلقت');
  const miss = await (await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'ليلى', body: 'الشحن متاح؟', eventId: 'a2', conversationId: hit.conversationId }, s.token)).json();
  assert.equal(miss.automationFired.length, 0, 'لا مطابقة لا إطلاق');
  const msgs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${hit.conversationId}/messages`, s.token)).json();
  const withSug = msgs.messages.find((m) => m.suggestion);
  assert.equal(withSug.suggestionMock, true, 'موسوم mock');
  assert.ok(withSug.suggestion.includes('ليلى'), 'القالب امتلأ باسم العميل من الرسالة');
});

test('إعادة تسليم نفس الحدث لا تكرر إطلاق القاعدة ولا الاقتراح', async () => {
  const s = await signup('auto2@x.com');
  await post(`/api/tenants/${s.tenantId}/automation/rules`, { name: 'شحن', matchText: 'شحن', replyTemplate: 'نراجع الشحن يدويًا.' }, s.token);
  await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'م', body: 'في شحن للجيزة؟', eventId: 'a9' }, s.token);
  await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'م', body: 'في شحن للجيزة؟', eventId: 'a9' }, s.token);
  const rules = await (await get(`/api/tenants/${s.tenantId}/automation/rules`, s.token)).json();
  assert.equal(rules.rules[0].fireCount, 1, 'إطلاق واحد رغم تكرار التسليم');
});

test('قاعدة معطلة لا تطلق، وصلاحيات قسم automation مفروضة، وعزل المستأجرين', async () => {
  const owner = await signup('auto3@x.com');
  const r = await (await post(`/api/tenants/${owner.tenantId}/automation/rules`, { name: 'ق', matchText: 'سعر', replyTemplate: 'رد' }, owner.token)).json();
  await post(`/api/tenants/${owner.tenantId}/automation/rules/${r.rule.id}`, { enabled: false }, owner.token);
  const fired = await (await post(`/api/tenants/${owner.tenantId}/inbox/simulate`, { customerName: 'س', body: 'السعر كام؟', eventId: 'a7' }, owner.token)).json();
  assert.equal(fired.automationFired.length, 0, 'المعطلة لا تطلق');
  const member = await signup('auto4@x.com');
  await post(`/api/tenants/${owner.tenantId}/members`, { email: 'auto4@x.com', sections: ['inbox'] }, owner.token);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/automation/rules`, member.token)).status, 403);
  assert.equal((await post(`/api/tenants/${owner.tenantId}/automation/rules`, { name: 'x', matchText: 'y', replyTemplate: 'z' }, member.token)).status, 403);
  assert.equal((await get(`/api/tenants/${owner.tenantId}/automation/rules`, (await signup('auto5@x.com')).token)).status, 404, 'مستأجر آخر');
});
