import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 128 (P3): حلقة عامل الإرسال المحلي — بوابة → استئجار → إعادة بوابة →
// نداء مزوّد وهمي → تسجيل → تسوية، بلا قفل SQL عبر الشبكة. تغطي مجموعتي
// dispatch-readiness 1-2: الإلغاء/تغيّر المراجعة بين الإدراج والنداء، الإعادة،
// والمجهول لا يحرّر الميزانية. كل النتائج تمرين محلي موسوم؛ sendAuthorized=false.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.PG_PORT = '5700';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { sendServiceText } = await import('../src/providers/whatsapp-client.mjs');
const { dispatchLocalOperation } = await import('../src/workers/local-dispatch.mjs');

let pools, repo, fake, fakePort, n = 0;
const PROVIDER_TOKEN = 'fixture-provider-token';
let fakeSeq = 0;
const fakeLog = { requests: [] };

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const m = req.url.match(/^\/v\d+\.0\/(\d+)\/messages$/);
      if (req.method === 'POST' && m) {
        if (req.headers.authorization !== `Bearer ${PROVIDER_TOKEN}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { code: 131000, message: 'bad token' } }));
        }
        fakeLog.requests.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [], messages: [{ id: `wamid.disp.${++fakeSeq}` }] }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
});
after(async () => { await new Promise((r) => fake.close(r)); await pools.stop(); });

const q = (s, sql, args = []) => withCtx(pools.appPool, s.ctx, async (c) => (await c.query(sql, args)).rows[0]?.r);
async function scene() {
  const s = await repo.signup({ email: `disp${++n}@x.test`, password: 'test-only-password', businessName: 'Disp' });
  s.ctx = { tenantId: s.tenantId, userId: s.userId, sessionHash: tokenHash(s.token), tenantSig: await repo.issueTenantContext(s.token, s.tenantId) };
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId; user.tenantSig = s.ctx.tenantSig;
  await repo.addProduct(user, s.tenantId, { title: 'قميص', price: 100, stock: 5 });
  const ch = await repo.createChannel(user, s.tenantId, { name: 'Fixture' });
  const ctx = await repo.channelKeyContext(ch.channel.id, ch.secret);
  const inbound = await repo.channelInbound(ch.channel.id, { customerName: 'Fixture', body: 'عايز قميص ×2', eventId: 'synthetic-event', externalParticipant: '201012345678', sender: '201012345678' }, ctx);
  const assist = await repo.salesAssist(user, s.tenantId, inbound.conversationId);
  const grant = await q(s, "select create_local_cost_grant($1,'sales-reply','+201012345678','USD',6,100,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 day') as r", [ch.channel.id]);
  return { s, quote: assist.quote, grant, ch };
}
const prep = (x) => q(x.s, 'select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r', [x.quote.id, x.grant.id, x.grant.revision, '30', 'fixture-rate', '2026-12-22T00:00:00Z']);
const worker = (s, operationId, sendFn) => dispatchLocalOperation({ query: (sql, args) => q(s, sql, args), operationId, sendFn });
const providerSend = () => ({ destination, text, callbackId }) =>
  sendServiceText({ baseUrl: `http://127.0.0.1:${fakePort}`, phoneNumberId: '555000111', token: PROVIDER_TOKEN, recipient: destination, text, callbackId });

test('adapter exception after claim records unknown, retains reservation and prevents replay send', async () => {
 const x=await scene(),op=await prep(x);let calls=0;
 const result=await worker(x.s,op.id,async()=>{calls++;throw new Error('fixture adapter dropped after possible acceptance');});
 assert.equal(result.outcome,'unknown');assert.equal(result.outboundState,'unknown');assert.equal(result.settled,'held');assert.equal(result.sendAuthorized,false);
 const reservation=(await pools.adminPool.query('select state,outcome_uncertain from local_cost_reservations where id=$1',[op.reservationId])).rows[0];
 assert.equal(reservation.state,'held');assert.equal(reservation.outcome_uncertain,true);
 const grant=(await pools.adminPool.query('select reserved,spent from local_cost_grants where id=$1',[x.grant.id])).rows[0];assert.equal(grant.reserved,'30');assert.equal(grant.spent,'0');
 const again=await worker(x.s,op.id,async()=>{calls++;return{state:'accepted',providerMessageId:'must-not-send'};});assert.equal(again.dispatched,false);assert.equal(calls,1);
 const late=await q(x.s,'select settle_local_cost($1,$2,$3,$4,$5,$6) as r',[op.reservationId,'exception-nocharge','no-charge',0,'USD',6]);assert.equal(late.error,'reconciliation-required');
});
