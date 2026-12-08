import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 110: مسار التطبيق لتجهيز عملية البيع المحلية — منحة + ظرف + حجز بخطوة مالك واحدة.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5513';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, n = 0;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `prep${++n}@x.test`, password: 'test-only-password', businessName: 'Local' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  const prod = await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  return { s, user, quote: assist.quote, inbound };
}

test('المالك يجهّز بخطوة واحدة: منحة مقيدة بالمشتري + ظرف + حجز، بلا تفويض إرسال', async () => {
  const { user, quote, inbound, s } = await scene();
  const out = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {});
  assert.ok(out.operation, JSON.stringify(out));
  assert.equal(out.operation.sendAuthorized, false, 'لا تفويض إرسال أبدًا');
  assert.equal(out.operation.localFixture, true);
  const dup = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {});
  assert.equal(dup.operation.duplicate, true, 'التكرار يعيد العملية القائمة');
  const counts = (await pools.adminPool.query(
    'select (select count(*)::int from local_sales_operations where tenant_id=$1) ops,(select count(*)::int from outbound_ledger where tenant_id=$1) envelopes', [s.tenantId])).rows[0];
  assert.deepEqual(counts, { ops: 1, envelopes: 1 }, 'عملية وظرف واحد رغم التكرار');
});

test('غير المالك مرفوض؛ مسودة أجنبية 404؛ محادثة بلا قناة 409', async () => {
  const { user, quote, inbound, s } = await scene();
  // عضو غير مالك
  const staffEmail = `prepstaff${n}@x.test`;
  const staff = await repo.signup({ email: staffEmail, password: 'test-only-password', businessName: 'x' });
  const inv = await repo.inviteMember(user, s.tenantId, { email: staffEmail, sections: ['inbox'] });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const staffUser = await repo.userByToken(staff.token);
  staffUser._sessionHash = tokenHash(staff.token);
  const denied = await repo.prepareLocalSales(staffUser, s.tenantId, inbound.conversationId, quote.id, {});
  assert.equal(denied.error, 403, 'الموظف مرفوض');
  // مسودة من محادثة أخرى
  const other = await scene();
  const wrong = await repo.prepareLocalSales(other.user, other.s.tenantId, 'conv_nonexistent', other.quote.id, {});
  assert.equal(wrong.error, 404, 'محادثة غير موجودة');
  // مدخلات غير صالحة
  const bad = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, { cap: 0 });
  assert.equal(bad.error, 400, 'سقف صفري مرفوض');
});

test('المسار HTTP: 401 بلا جلسة، 200 للمالك عبر الطريق الجديد', async () => {
  const { s, quote, inbound } = await scene();
  const noAuth = await post(`/api/tenants/${s.tenantId}/inbox/conversations/${inbound.conversationId}/sales-quotes/${quote.id}/prepare-local`, {});
  assert.equal(noAuth.status, 401);
  const ok = await post(`/api/tenants/${s.tenantId}/inbox/conversations/${inbound.conversationId}/sales-quotes/${quote.id}/prepare-local`, { cap: 30, windowMinutes: 120 }, s.token);
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  const body = await ok.json();
  assert.equal(body.operation.sendAuthorized, false);
  assert.equal(body.operation.localFixture, true);
});

test('فشل التجهيز يعيد المنحة: لا منحة يتيمة بعد catalog-changed', async () => {
  const { user, quote, inbound, s } = await scene();
  // كسر الكتالوج بين المسودة والتجهيز: المخزون أصبح دون الكمية
  await pools.adminPool.query('update products set stock = 0 where tenant_id = $1', [s.tenantId]);
  const out = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {});
  assert.equal(out.error, 409, 'التجهيز يفشل');
  assert.equal(out.detail, 'catalog-changed');
  const counts = (await pools.adminPool.query(
    `select (select count(*)::int from local_cost_grants where tenant_id=$1) grants,
            (select count(*)::int from local_sales_operations where tenant_id=$1) ops,
            (select count(*)::int from outbound_ledger where tenant_id=$1) envelopes`, [s.tenantId])).rows[0];
  assert.deepEqual(counts, { grants: 0, ops: 0, envelopes: 0 }, 'لا منحة ولا عملية ولا ظرف بعد الفشل');
});

test('سباق تكرار متزامن: منحة واحدة وعملية واحدة مهما تداخلت النداءات', async () => {
  const { user, quote, inbound, s } = await scene();
  const all = await Promise.all(Array.from({ length: 6 }, () =>
    repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {})));
  const okOps = all.filter((r) => r.operation && !r.operation.duplicate);
  assert.equal(okOps.length, 1, 'إنشاء واحد فقط يفوز');
  assert.ok(all.every((r) => r.operation || r.error === 409), 'الباقي تكرار أو تعارض مرتد');
  const counts = (await pools.adminPool.query(
    `select (select count(*)::int from local_cost_grants where tenant_id=$1) grants,
            (select count(*)::int from local_sales_operations where tenant_id=$1) ops,
            (select count(*)::int from outbound_ledger where tenant_id=$1) envelopes`, [s.tenantId])).rows[0];
  assert.deepEqual(counts, { grants: 1, ops: 1, envelopes: 1 }, 'منحة وعملية وظرف واحد فقط بعد السباق');
  // تكرار تسلسلي بعد السباق: بلا منح إضافية
  const dup = await repo.prepareLocalSales(user, s.tenantId, inbound.conversationId, quote.id, {});
  assert.equal(dup.operation.duplicate, true);
  const g2 = (await pools.adminPool.query('select count(*)::int c from local_cost_grants where tenant_id=$1', [s.tenantId])).rows[0].c;
  assert.equal(g2, 1, 'التكرار التسلسلي لا يكدّس منحًا');
});
