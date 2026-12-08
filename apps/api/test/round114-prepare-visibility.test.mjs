import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 114 (مراجعة): قدرة التجهيز المحلي يؤكدها الخادم — canPrepare=true للمالك فقط،
// false الصريحة للموظف صاحب قسم الوارد، و404 لغير العضو. الواجهة تُخفي الزر ما لم تصل
// true صريحة (فشل مغلق: تحميل/خطأ/تبديل مستأجر = بلا زر).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5515';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, repo, server, base, n = 0;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

async function scene() {
  const s = await repo.signup({ email: `vis${++n}@x.test`, password: 'test-only-password', businessName: 'Local' });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-' + n, externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  return { s, user, quote: assist.quote, inbound };
}

test('المالك يرى canPrepare=true والموظف false الصريحة وغير العضو 404', async () => {
  const { user, quote, inbound, s } = await scene();
  const own = await repo.listSalesQuotes(user, s.tenantId, inbound.conversationId);
  assert.equal(own.canPrepare, true, 'المالك مالك القدرة');
  assert.ok(own.quotes.find((q) => q.id === quote.id));
  const staffEmail = `visstaff${n}@x.test`;
  const staff = await repo.signup({ email: staffEmail, password: 'test-only-password', businessName: 'x' });
  const inv = await repo.inviteMember(user, s.tenantId, { email: staffEmail, sections: ['inbox'] });
  assert.equal(inv.ok, true, JSON.stringify(inv));
  const staffUser = await repo.userByToken(staff.token);
  staffUser._sessionHash = tokenHash(staff.token);
  const st = await repo.listSalesQuotes(staffUser, s.tenantId, inbound.conversationId);
  assert.equal(st.error, undefined, 'الموظف يقرأ المسودات');
  assert.equal(st.canPrepare, false, 'false صريحة لا غياب حقل — الواجهة تفشل مغلقة');
  const outsider = await repo.signup({ email: `visout${n}@x.test`, password: 'test-only-password', businessName: 'y' });
  const outUser = await repo.userByToken(outsider.token);
  outUser._sessionHash = tokenHash(outsider.token);
  const denied = await repo.listSalesQuotes(outUser, s.tenantId, inbound.conversationId);
  assert.equal(denied.error, 404);
});

test('المسار HTTP: 401 بلا جلسة، canPrepare=false للموظف و=true للمالك', async () => {
  const { user, inbound, s } = await scene();
  const conv = inbound.conversationId;
  const noAuth = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/sales-quotes`);
  assert.equal(noAuth.status, 401);
  const staffEmail = `vishttp${n}@x.test`;
  const staff = await repo.signup({ email: staffEmail, password: 'test-only-password', businessName: 'x' });
  await repo.inviteMember(user, s.tenantId, { email: staffEmail, sections: ['inbox'] });
  const stRes = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/sales-quotes`, { headers: { authorization: `Bearer ${staff.token}` } });
  assert.equal(stRes.status, 200);
  assert.equal((await stRes.json()).canPrepare, false);
  const owRes = await call(`/api/tenants/${s.tenantId}/inbox/conversations/${conv}/sales-quotes`, { headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(owRes.status, 200);
  assert.equal((await owRes.json()).canPrepare, true);
});
