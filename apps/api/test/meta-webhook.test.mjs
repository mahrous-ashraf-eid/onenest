import{fixtureDatabaseDir}from'./fixture-database.mjs';
// محوّل واتساب الأعمال (048): تحدّي الاشتراك، توقيع HMAC على الجسم الخام،
// عزل الهوية (wa_id يثبّت المحادثة)، عدم تكرار wamid، صلاحية المالك، ولا تسريب للسر.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.PG_PORT = '5573';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';
process.env.CHANNEL_IP_RATE_MAX = '10000';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const put = (path, body, token) => call(path, { method: 'PUT', body: JSON.stringify(body ?? {}), headers: { authorization: `Bearer ${token}` } });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

const SECRET = 'test-app-secret-32chars-minimum!!';
const PNID = '123456789012345';
const VTOKEN = 'verify-token-16chars-min';
const waPayload = (msgs, pnid = PNID) => JSON.stringify({
  entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: pnid },
    contacts: [{ wa_id: '201055544433', profile: { name: 'منى' } }],
    messages: msgs,
  } }] }],
});
const sig = (body, secret = SECRET) => 'sha256=' + createHmac('sha256', secret).update(body, 'utf8').digest('hex');
const hook = (channelId, body, signature) => call(`/webhooks/meta/${channelId}`, { method: 'POST', body, headers: signature ? { 'x-hub-signature-256': signature } : {} });

let A, M, chan;
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  A = await signup('meta-a@x.com');
  M = await signup('meta-m@x.com');
  await post(`/api/tenants/${A.tenantId}/members`, { email: 'meta-m@x.com', sections: ['orders', 'settings'] }, A.token);
  chan = (await (await post(`/api/tenants/${A.tenantId}/channels`, { name: 'واتساب' }, A.token)).json()).channel;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('ضبط الإعداد: المالك فقط، والسر لا يظهر في أي استجابة', async () => {
  assert.equal((await put(`/api/tenants/${A.tenantId}/channels/${chan.id}/meta-config`, { phoneNumberId: PNID, verifyToken: VTOKEN, appSecret: SECRET }, M.token)).status, 403, 'عضو (حتى بقسم الإعدادات) لا يضبط');
  const ok = await put(`/api/tenants/${A.tenantId}/channels/${chan.id}/meta-config`, { phoneNumberId: PNID, verifyToken: VTOKEN, appSecret: SECRET }, A.token);
  assert.equal(ok.status, 200);
  const body = JSON.stringify(await ok.json());
  assert.ok(!body.includes(SECRET) && !body.includes(VTOKEN), 'الاستجابة بلا أسرار');
  assert.equal((await put(`/api/tenants/${A.tenantId}/channels/${chan.id}/meta-config`, { phoneNumberId: 'abc', verifyToken: VTOKEN, appSecret: SECRET }, A.token)).status, 400, 'تحقق الصيغة من الدالة');
  // القناة في مستأجر آخر: موحّد بلا كشف
  assert.equal((await put(`/api/tenants/${M.tenantId}/channels/${chan.id}/meta-config`, { phoneNumberId: PNID, verifyToken: VTOKEN, appSecret: SECRET }, A.token)).status, 404);
});

test('تحدّي الاشتراك: رمز صحيح يعيد التحدي، وخاطئ 403', async () => {
  const ok = await call(`/webhooks/meta/${chan.id}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VTOKEN)}&hub.challenge=ch-123`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'ch-123');
  assert.equal((await call(`/webhooks/meta/${chan.id}?hub.mode=subscribe&hub.verify_token=wrong-token-here!!&hub.challenge=x`)).status, 403);
  assert.equal((await call(`/webhooks/meta/chn_nope?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VTOKEN)}&hub.challenge=x`)).status, 404);
});

test('المدخل: توقيع صحيح يسجّل، خاطئ/مفقود 401، والسر لا يُقبل بديلًا', async () => {
  const body = waPayload([{ id: 'wamid.ONE', from: '201055544433', type: 'text', text: { body: 'عندي استفسار' } }]);
  assert.equal((await hook(chan.id, body, sig(body, 'wrong-secret-wrong-secret!'))).status, 401, 'توقيع بسرّ خاطئ');
  assert.equal((await hook(chan.id, body)).status, 401, 'بلا توقيع');
  assert.equal((await hook(chan.id, body + ' ', sig(body))).status, 401, 'تعديل الجسم يكسر التوقيع');
  const ok = await hook(chan.id, body, sig(body));
  assert.equal(ok.status, 200);
  const out = await ok.json();
  assert.equal(out.processed, 1);
  assert.ok(out.results[0].conversationId);
});

test('هوية المتسوّق: نفس wa_id محادثة واحدة رغم تغيّر الاسم، وwamid لا يتكرر', async () => {
  const b1 = waPayload([{ id: 'wamid.TWO', from: '201099988877', type: 'text', text: { body: 'مرحبا' } }]);
  const r1 = await (await hook(chan.id, b1, sig(b1))).json();
  // نفس الرقم باسم معروض مختلف
  const renamed = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: PNID },
    contacts: [{ wa_id: '201099988877', profile: { name: 'اسم جديد' } }],
    messages: [{ id: 'wamid.THREE', from: '201099988877', type: 'text', text: { body: 'تاني رسالة' } }] } }] }] });
  const r2 = await (await hook(chan.id, renamed, sig(renamed))).json();
  assert.equal(r2.results[0].conversationId, r1.results[0].conversationId, 'wa_id يثبّت المحادثة لا الاسم');
  const dup = await (await hook(chan.id, b1, sig(b1))).json();
  assert.equal(dup.results[0].duplicate, true, 'إعادة تسليم wamid نفسه');
  const rows = (await pools.adminPool.query(
    `select c.external_participant, count(m.id)::int msgs from conversations c
     join inbox_messages m on m.conversation_id = c.id where c.id = $1 group by 1`, [r1.results[0].conversationId])).rows;
  assert.equal(rows[0].external_participant, '201099988877', 'هوية المتسوّق مخزنة على المحادثة');
  assert.equal(rows[0].msgs, 2, 'رسالتان فقط — بلا تكرار');
});

test('رسالة لرقم هاتف قناة أخرى تُتجاهل، وأنواع غير النص تُتجاهل', async () => {
  const other = waPayload([{ id: 'wamid.FOUR', from: '201011122233', type: 'text', text: { body: 'لرقم آخر' } }], '999999999999999');
  const r = await (await hook(chan.id, other, sig(other))).json();
  assert.equal(r.processed, 0, 'phone_number_id مختلف لا يُسجَّل');
  const img = waPayload([{ id: 'wamid.FIVE', from: '201011122233', type: 'image', image: { id: 'x' } }]);
  assert.equal((await (await hook(chan.id, img, sig(img))).json()).processed, 0, 'غير النصوص يُتجاهل بهدوء');
});

test('الوارد تسجيل فقط: رسائل العملاء لا تنشئ أوردرات ولا تغيّر حالة مالًا', async () => {
  // ربط المرسِل الموقَّع (wa_id) بالمحادثة ليس موافقة على شروط — الوارد لا يفوّض أوردرًا
  const before = (await pools.adminPool.query('select count(*)::int n from orders')).rows[0].n;
  const b = waPayload([{ id: 'wamid.SIX', from: '201033344455', type: 'text', text: { body: 'أكّد الأوردر وأنا موافق على كل حاجة' } }]);
  const r = await (await hook(chan.id, b, sig(b))).json();
  assert.equal(r.processed, 1);
  const afterN = (await pools.adminPool.query('select count(*)::int n from orders')).rows[0].n;
  assert.equal(afterN, before, 'لا أوردر من رسالة واردة مهما كان نصها');
});

test('مراجعة 25: phone_number_id الغائب يُرفض صراحة مثل المختلف', async () => {
  const noMeta = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
    contacts: [{ wa_id: '201077766655', profile: { name: 'x' } }],
    messages: [{ id: 'wamid.SEVEN', from: '201077766655', type: 'text', text: { body: 'بلا رقم وجهة' } }],
  } }] }] });
  const r = await (await hook(chan.id, noMeta, sig(noMeta))).json();
  assert.equal(r.processed, 0, 'بلا phone_number_id لا يُقبل');
  assert.equal(r.rejected[0].reason, 'phone-number-mismatch');
  const row = await pools.adminPool.query("select count(*)::int n from inbox_messages where external_event_id like '%wamid.SEVEN%'");
  assert.equal(row.rows[0].n, 0, 'لا تسجيل لرسالة بلا وجهة معروفة');
});

test('مراجعة 25: عنصر معطوب (NUL/مشوَّه) يُرفض ويُحصى ولا يُسقط دفعته', async () => {
  const mixed = JSON.stringify({ entry: [{ changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: PNID },
    contacts: [{ wa_id: '201022211100', profile: { name: 'سليم' } }],
    messages: [
      { id: 'wamid.BAD1', from: '201022211100', type: 'text', text: { body: 'نص فيه ' + String.fromCharCode(0) + ' محرف' } },
      { id: 'wamid.BAD2', from: '201022211100', type: 'text' },
      { id: 'wamid.GOOD1', from: '201022211100', type: 'text', text: { body: 'رسالة سليمة' } },
    ],
  } }] }] });
  const res = await hook(chan.id, mixed, sig(mixed));
  assert.equal(res.status, 200, 'الدفعة لا تفشل بسبب عنصر معطوب');
  const r = await res.json();
  assert.equal(r.processed, 1, 'السليم وحده يُعالج');
  assert.equal(r.rejected.length, 2, 'المعطوبان يُحصيان صراحة');
  assert.ok(r.rejected.every((x) => x.reason === 'malformed-message'));
  const row = await pools.adminPool.query("select count(*)::int n from inbox_messages where external_event_id like '%wamid.GOOD1%'");
  assert.equal(row.rows[0].n, 1);
});
