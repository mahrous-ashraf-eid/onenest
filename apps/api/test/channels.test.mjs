import{fixtureDatabaseDir}from'./fixture-database.mjs';
// قنوات الويبهوك الواردة الحقيقية: إنشاء بمفتاح يظهر مرة، تحقق DB من المفتاح،
// عدم تكرار الأحداث، الإيقاف الفوري، عزل المستأجرين، وصلاحيات قسم settings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5452';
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
  // سقف فيض IP الافتراضي (300/دقيقة) يقطعه حجم طلبات هذا الملف نفسه — نرفعه هنا،
  // وسلوك الفيض نفسه يُختبر بقيمته الافتراضية في سيناريو مخصص أدناه إن لزم.
  process.env.CHANNEL_IP_RATE_MAX = '10000';
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

test('الإنشاء يعيد المفتاح مرة واحدة ونقطة النهاية، والقائمة لا تكشف أي سر', async () => {
  const s = await signup('ch1@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/channels`, { name: 'موقعي' }, s.token);
  assert.equal(r.status, 201);
  const c = (await r.json());
  assert.match(c.secret, /^whk_[0-9a-f]{48}$/);
  assert.equal(c.channel.endpoint, `/api/channels/${c.channel.id}/inbound`);
  const list = await (await get(`/api/tenants/${s.tenantId}/channels`, s.token)).json();
  assert.equal(list.channels.length, 1);
  assert.equal(list.channels[0].secret, undefined, 'القائمة لا تعيد المفتاح');
  assert.equal(list.channels[0].secret_hash, undefined, 'القائمة لا تعيد الهاش');
  assert.equal(list.channels[0].status, 'active');
});

test('رسالة واردة حقيقية بالمفتاح الصحيح تُسجَّل موسومة webhook (ليست محاكاة)', async () => {
  const s = await signup('ch2@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'متجر خارجي' }, s.token)).json();
  const r = await post(c.channel.endpoint, { customerName: 'عميل حقيقي', body: 'عايز أطلب الهودي', eventId: 'ext-1' }, null, { 'x-channel-key': c.secret });
  assert.equal(r.status, 201);
  const out = await r.json();
  assert.equal(out.simulated, false, 'ليست محاكاة');
  assert.equal(out.channel, 'webhook');
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations.length, 1);
  assert.equal(convs.conversations[0].customerName, 'عميل حقيقي');
});

test('مفتاح غلط أو غائب 401 ولا رسالة تُسجَّل، وتكرار الحدث لا يضاعف الرسالة', async () => {
  const s = await signup('ch3@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  assert.equal((await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'e1' }, null, { 'x-channel-key': 'whk_wrong' })).status, 401);
  assert.equal((await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'e1' })).status, 401, 'بلا مفتاح');
  const ok = await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'e1' }, null, { 'x-channel-key': c.secret });
  assert.equal(ok.status, 201);
  const dup = await (await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'e1' }, null, { 'x-channel-key': c.secret })).json();
  assert.equal(dup.duplicate, true, 'إعادة تسليم الحدث نفسه لا تكرر');
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations.length, 1);
  const msgs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${convs.conversations[0].id}/messages`, s.token)).json();
  assert.equal(msgs.messages.length, 1, 'رسالة واحدة رغم المحاولات الأربع');
});

test('الإيقاف فوري: المفتاح نفسه يُرفض بعد revoke، ولا يمكن إيقاف قناة مرتين', async () => {
  const s = await signup('ch4@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/channels/${c.channel.id}/revoke`, {}, s.token)).status, 200);
  assert.equal((await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'e9' }, null, { 'x-channel-key': c.secret })).status, 401, 'القناة الموقوفة ترفض مفتاحها');
  assert.equal((await post(`/api/tenants/${s.tenantId}/channels/${c.channel.id}/revoke`, {}, s.token)).status, 404);
});

test('العزل: قناة مستأجر لا تكتب في محادثة مستأجر آخر، وقائمة القنوات لا تتسرب', async () => {
  const a = await signup('ch5a@x.com');
  const b = await signup('ch5b@x.com');
  const ca = await (await post(`/api/tenants/${a.tenantId}/channels`, { name: 'قناة أ' }, a.token)).json();
  // محادثة تابعة لب
  await post(`/api/tenants/${b.tenantId}/inbox/simulate`, { customerName: 'عميل ب', body: 'مرحبا', eventId: 'b-1' }, b.token);
  const convsB = await (await get(`/api/tenants/${b.tenantId}/inbox/conversations`, b.token)).json();
  const r = await post(ca.channel.endpoint, { body: 'تسلل', eventId: 'x-1', conversationId: convsB.conversations[0].id }, null, { 'x-channel-key': ca.secret });
  assert.equal(r.status, 404, 'محادثة مستأجر آخر = 404 موحد');
  // قائمة قنوات أ لا تُظهر قنوات ب، وب لا يصل لقنوات أ إطلاقًا
  const listB = await (await get(`/api/tenants/${b.tenantId}/channels`, b.token)).json();
  assert.equal(listB.channels.length, 0);
  assert.equal((await get(`/api/tenants/${a.tenantId}/channels`, b.token)).status, 404);
});

test('صلاحيات القسم: عضو بقسم الرسايل فقط لا ينشئ ولا يوقف قنوات (403)', async () => {
  const s = await signup('ch6@x.com');
  await post('/api/signup', { email: 'ch6m@x.com', password: 'password123', businessName: 'عضوية' });
  await post(`/api/tenants/${s.tenantId}/members`, { email: 'ch6m@x.com', sections: ['inbox'] }, s.token);
  const m = await (await post('/api/login', { email: 'ch6m@x.com', password: 'password123' })).json();
  assert.equal((await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, m.token)).status, 403);
  assert.equal((await get(`/api/tenants/${s.tenantId}/channels`, m.token)).status, 403);
});

test('دور التطبيق المباشر لا يستطيع اصطناع سياق قناة (دالة الإصدار لدور المصادقة فقط)', async () => {
  const s = await signup('ch7@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  // اعتماد wakeel_app «مُسرب»: لا قراءة للقنوات بلا سياق موقّع، ولا استدعاء لدالة الإصدار
  const read = await pools.appPool.query('select count(*)::int n from tenant_channels');
  assert.equal(read.rows[0].n, 0, 'RLS تحجب حتى العدّ بلا توقيع');
  await assert.rejects(
    pools.appPool.query('select issue_channel_context($1, $2)', [c.channel.id, 'whk_anything']),
    /role not authorized|permission denied/);
});

test('تحقق المدخل: أنواع غير نصية وأطوال ضخمة مرفوضة 400 قبل أي تحقق من المفتاح', async () => {
  const s = await signup('ch8@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  const bad = [
    { customerName: 'x', body: 42, eventId: 'e1' },           // body رقم
    { customerName: 'x', body: 'hi', eventId: ['e1'] },        // eventId مصفوفة
    { customerName: 'x', body: 'أ'.repeat(4001), eventId: 'e1' }, // نص ضخم
    { customerName: 'x'.repeat(200), body: 'hi', eventId: 'e1' }, // اسم ضخم
    { customerName: 'x', body: 'hi', eventId: 'e1', conversationId: 5 }, // محادثة رقمية
  ];
  for (const b of bad) {
    assert.equal((await post(c.channel.endpoint, b, null, { 'x-channel-key': c.secret })).status, 400, JSON.stringify(b).slice(0, 50));
  }
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations.length, 0, 'لا شيء سُجّل من المدخلات المرفوضة');
});

test('إعادة التسليم تعيد معرّف المحادثة الأصلي المسجل فعلًا (لا معرّفًا جديدًا)', async () => {
  const s = await signup('ch9@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  const first = await (await post(c.channel.endpoint, { customerName: 'عميل', body: 'أهلًا', eventId: 'dup-1' }, null, { 'x-channel-key': c.secret })).json();
  const replay = await (await post(c.channel.endpoint, { customerName: 'عميل', body: 'أهلًا', eventId: 'dup-1' }, null, { 'x-channel-key': c.secret })).json();
  assert.equal(replay.duplicate, true);
  assert.equal(replay.conversationId, first.conversationId, 'المحادثة الأصلية الثابتة');
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations[0].id, first.conversationId, 'موجودة فعلًا');
});

test('أقل صلاحية: سياق قناة صحيح لا يحذف ولا يعدّل سجل المحادثات أو الرسائل', async () => {
  const s = await signup('ch10@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  await post(c.channel.endpoint, { customerName: 'عميل', body: 'رسالة محفوظة', eventId: 'keep-1' }, null, { 'x-channel-key': c.secret });
  const raw = (await pools.authPool.query('select issue_channel_context($1,$2) as ctx', [c.channel.id, c.secret])).rows[0].ctx;
  const sep = raw.indexOf(':');
  const tid = raw.slice(0, sep), sig = raw.slice(sep + 1);
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await cc.query("select set_config('app.user_id','',true), set_config('app.tenant_id',$1,true), set_config('app.is_platform','off',true), set_config('app.tenant_sig',$2,true), set_config('app.session_hash','',true), set_config('app.channel_id',$3,true)", [tid, sig, c.channel.id]);
    const del = await cc.query('delete from conversations');
    assert.equal(del.rowCount, 0, 'لا حذف بسياق قناة');
    const upd = await cc.query("update inbox_messages set body = 'معدّل'");
    assert.equal(upd.rowCount, 0, 'لا تعديل بسياق قناة');
    await cc.query('rollback');
  } finally { cc.release(); }
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations[0].lastMessage, 'رسالة محفوظة', 'السجل سليم');
});

test('سقف إنشاء المحادثات لكل قناة: التجاوز 429 والمحادثة القائمة تظل تستقبل', async () => {
  process.env.CHANNEL_MAX_CONVS_PER_HOUR = '2';
  try {
    const s = await signup('ch11@x.com');
    const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
    const r1 = await post(c.channel.endpoint, { customerName: 'أ', body: 'm1', eventId: 'c1' }, null, { 'x-channel-key': c.secret });
    const convId = (await r1.json()).conversationId;
    assert.equal(r1.status, 201);
    assert.equal((await post(c.channel.endpoint, { customerName: 'ب', body: 'm2', eventId: 'c2' }, null, { 'x-channel-key': c.secret })).status, 201);
    assert.equal((await post(c.channel.endpoint, { customerName: 'ج', body: 'm3', eventId: 'c3' }, null, { 'x-channel-key': c.secret })).status, 429, 'ثالث محادثة جديدة خلال الساعة مرفوضة');
    // رسالة على محادثة قائمة لا تُحسب ضمن السقف
    assert.equal((await post(c.channel.endpoint, { body: 'm4', eventId: 'c4', conversationId: convId }, null, { 'x-channel-key': c.secret })).status, 201);
  } finally { delete process.env.CHANNEL_MAX_CONVS_PER_HOUR; }
});

test('سقف معدل القناة: طلبات فوق الحد 429 حتى بمفتاح صحيح', async () => {
  process.env.CHANNEL_RATE_MAX = '5';
  try {
    const s = await signup('ch12@x.com');
    const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
    let last = 0;
    for (let i = 0; i < 7; i++)
      last = (await post(c.channel.endpoint, { customerName: 'x', body: 'hi', eventId: 'rl-' + i }, null, { 'x-channel-key': c.secret })).status;
    assert.equal(last, 429);
  } finally { delete process.env.CHANNEL_RATE_MAX; }
});

test('فصل السقوف: مفاتيح خاطئة كثيرة لا تحجب المفتاح الصحيح من نفس الـIP ولا قناة أخرى (شكل مسبار r13)', async () => {
  const s = await signup('ch13@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'مستهدفة' }, s.token)).json();
  const c2 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'أخرى' }, s.token)).json();
  let saw401 = false, saw429 = false;
  for (let i = 0; i < 70; i++) {
    const st = (await post(c.channel.endpoint, { customerName: 'x', body: 'x', eventId: 'a' + i }, null, { 'x-channel-key': 'whk_attacker' + i })).status;
    if (st === 401) saw401 = true; else if (st === 429) saw429 = true;
  }
  assert.ok(saw401 && saw429, 'الفاشل يُقفل بعد عتبة');
  // المفتاح الصحيح من نفس الـIP: القناة المستهدفة وقناة أخرى كلتاهما تعملان
  assert.equal((await post(c.channel.endpoint, { customerName: 'ز', body: 'حقيقي', eventId: 'r1' }, null, { 'x-channel-key': c.secret })).status, 201, 'المفتاح الصحيح لا يُحجب بإساءة غيره');
  assert.equal((await post(c2.channel.endpoint, { customerName: 'ز', body: 'حقيقي', eventId: 'r2' }, null, { 'x-channel-key': c2.secret })).status, 201, 'قناة أخرى من نفس الـIP لا تُحجب');
});

test('ترويسة x-forwarded-for المزوّرة لا تنقل الهوية ولا تفتح قفلًا (بدون TRUST_PROXY)', async () => {
  const s = await signup('ch14@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  for (let i = 0; i < 35; i++)
    await post(c.channel.endpoint, { customerName: 'x', body: 'x', eventId: 'x' + i }, null, { 'x-channel-key': 'whk_bad' + i });
  // الـIP الحقيقي مقفل للمفاتيح الخاطئة — تزوير XFF لا يغيّر ذلك
  assert.equal((await post(c.channel.endpoint, { customerName: 'x', body: 'x', eventId: 'x-spoof' }, null, { 'x-channel-key': 'whk_bad_more', 'x-forwarded-for': '9.9.9.9' })).status, 429);
  // والمفتاح الصحيح مع XFF مزوّر يعمل (الهوية = IP الاتصال، ولا تأثير للترويسة)
  assert.equal((await post(c.channel.endpoint, { customerName: 'ز', body: 'ok', eventId: 'x-ok' }, null, { 'x-channel-key': c.secret, 'x-forwarded-for': '9.9.9.9' })).status, 201);
});

test('فيض معرّفات قنوات عشوائية لا يُسقط القنوات الحقيقية ولا ينمّي الذاكرة بلا سقف', async () => {
  const s = await signup('ch15@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  for (let i = 0; i < 300; i++)
    await post(`/api/channels/chn_rand${i}/inbound`, { customerName: 'x', body: 'x', eventId: 'e' + i }, null, { 'x-channel-key': 'k' });
  const r = await post(c.channel.endpoint, { customerName: 'ز', body: 'بعد الفيض', eventId: 'post-flood' }, null, { 'x-channel-key': c.secret });
  assert.equal(r.status, 201, 'القناة الحقيقية تعمل بعد فيض المعرّفات العشوائية');
});

test('قصر الحقن: سياق قناة صحيح لا ينسب محادثة لقناة أخرى ولا يحقن في محادثتها (038)', async () => {
  const s = await signup('ch16@x.com');
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'أ' }, s.token)).json();
  const c2 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ب' }, s.token)).json();
  await post(c2.channel.endpoint, { customerName: 'عميل ب', body: 'msg', eventId: 'b1' }, null, { 'x-channel-key': c2.secret });
  const raw = (await pools.authPool.query('select issue_channel_context($1,$2) as ctx', [c.channel.id, c.secret])).rows[0].ctx;
  const sep = raw.indexOf(':');
  const tid = raw.slice(0, sep), sig = raw.slice(sep + 1);
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await cc.query("select set_config('app.user_id','',true), set_config('app.tenant_id',$1,true), set_config('app.is_platform','off',true), set_config('app.tenant_sig',$2,true), set_config('app.session_hash','',true), set_config('app.channel_id',$3,true)", [tid, sig, c.channel.id]);
    // نسبة لقناة أخرى: مرفوض (نقطة حفظ لأن رفض RLS يجهض المعاملة)
    await cc.query('savepoint sp1');
    await assert.rejects(
      cc.query("insert into conversations(id,tenant_id,channel,customer_name,channel_id) values('cx1',$1,'webhook','x',$2)", [tid, c2.channel.id]),
      /row-level security|policy/i, 'محادثة بمعرّف قناة مغاير مرفوضة');
    await cc.query('rollback to savepoint sp1');
    // حقن في محادثة القناة الأخرى القائمة: مرفوض
    const other = await cc.query("select id from conversations where channel_id = $1", [c2.channel.id]);
    await assert.rejects(
      cc.query("insert into inbox_messages(id,tenant_id,conversation_id,direction,body,external_event_id) values('mx1',$1,$2,'inbound','pwn','ev1')", [tid, other.rows[0].id]),
      /row-level security|policy/i, 'رسالة في محادثة قناة أخرى مرفوضة');
    await cc.query('rollback to savepoint sp1');
    // المسار السليم: محادثة ورسالة للقناة نفسها يعملان
    await cc.query("insert into conversations(id,tenant_id,channel,customer_name,channel_id) values('cx2',$1,'webhook','x',$2)", [tid, c.channel.id]);
    const ok = await cc.query("insert into inbox_messages(id,tenant_id,conversation_id,direction,body,external_event_id) values('mx2',$1,'cx2','inbound','ok','ev2')", [tid]);
    assert.equal(ok.rowCount, 1, 'الحقن ضمن القناة نفسها يعمل');
    await cc.query('rollback');
  } finally { cc.release(); }
});

test('معرّف محادثة لقناة أخرى أو لمحاكاة (channel_id خالٍ): 404 نظيف لا 500 (شكل مسبار r15)', async () => {
  const s = await signup('ch17@x.com');
  const c1 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'أ' }, s.token)).json();
  const c2 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ب' }, s.token)).json();
  const r1 = await (await post(c1.channel.endpoint, { customerName: 'عميل', body: 'm', eventId: 'o1' }, null, { 'x-channel-key': c1.secret })).json();
  // محادثة القناة الأخرى
  const cross = await post(c2.channel.endpoint, { body: 'تسلل', eventId: 'x1', conversationId: r1.conversationId }, null, { 'x-channel-key': c2.secret });
  assert.equal(cross.status, 404, 'قناة أخرى ⇒ 404 لا 500');
  // محادثة محاكاة (channel_id خالٍ) عبر مسار الويب الداخلي
  const sim = await (await post(`/api/tenants/${s.tenantId}/inbox/simulate`, { customerName: 'زائر', body: 'hi', eventId: 'sim-1' }, s.token)).json();
  const legacy = await post(c1.channel.endpoint, { body: 'تسلل', eventId: 'x2', conversationId: sim.conversationId }, null, { 'x-channel-key': c1.secret });
  assert.equal(legacy.status, 404, 'محاكاة/قديمة ⇒ 404 لا 500');
  // المحادثة الخاصة بالقناة نفسها تظل تعمل
  assert.equal((await post(c1.channel.endpoint, { body: 'متابعة', eventId: 'x3', conversationId: r1.conversationId }, null, { 'x-channel-key': c1.secret })).status, 201);
});

test('حدث أوردر عبر القناة: ماليات من القاعدة فقط، سجل وارد بنفس المعاملة، وإعادة تسليم بلا أوردر ثانٍ', async () => {
  const s = await signup('ch18@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي أسود', price: 500, stock: 10 }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'متجر' }, s.token)).json();
  const r = await post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 2, customerName: 'عميل ويبهوك', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع التحرير 12، الدقي', landmark: 'بجوار الصيدلية', notes: 'الاتصال قبل التوصيل', eventId: 'ord-1', price: 1, shipping: 0, total: 2 }, null, { 'x-channel-key': c.secret });
  assert.equal(r.status, 201, JSON.stringify(await r.clone?.().json?.().catch(() => ({}))));
  const out = await r.json();
  assert.equal(out.order.status, 'summary', 'ملخص بانتظار تأكيد المالك');
  assert.equal(out.order.total, 1060, 'الإجمالي من القاعدة: 500×2+60 — الحقول المالية المرسلة مُتجاهلة');
  assert.equal(out.order.unitPrice, 500);
  assert.equal(out.order.shipping, 60);
  assert.equal(out.order.sourceChannelId, c.channel.id, 'منسوب للقناة');
  // يظهر في قائمة أوردرات المالك
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders.orders.length, 1);
  assert.equal(orders.orders[0].addressDetails, 'شارع التحرير 12، الدقي', 'العنوان التفصيلي محفوظ ويظهر للمالك');
  assert.equal(orders.orders[0].landmark, 'بجوار الصيدلية');
  assert.equal(orders.orders[0].notes, 'الاتصال قبل التوصيل');
  assert.equal(orders.orders[0].paymentMethod, 'cod', 'الدفع عند الاستلام افتراضيًا');
  assert.equal(orders.orders[0].paymentStatus, 'unpaid', 'COD بلا تحقق مسبق');
  // وسجل وارد مرئي في المحادثات
  const convs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations[0].lastMessage.includes('طلب جديد'), true);
  // إعادة تسليم نفس eventId: duplicate بلا أوردر ثانٍ
  const rep = await (await post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 2, customerName: 'عميل ويبهوك', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع التحرير 12، الدقي', eventId: 'ord-1' }, null, { 'x-channel-key': c.secret })).json();
  assert.equal(rep.duplicate, true);
  assert.equal(rep.conversationId, out.conversationId, 'المحادثة الأصلية الثابتة');
  const orders2 = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders2.orders.length, 1, 'لا أوردر ثانٍ');
  // المخزون لم يُخصم (الحجز عند التأكيد كمسار addOrder)
  const prods = await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json();
  assert.equal(prods.products[0].stock, 10, 'لا خصم مخزون قبل التأكيد');
});

test('حدث أوردر: تحقق المدخل والحالات التجارية نظيفة (مخزون/محافظة/هاتف) بلا 500', async () => {
  const s = await signup('ch19@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'كاب', price: 200, stock: 1 }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  const ord = (over) => post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'الجيزة', addressDetails: 'شارع 9', eventId: 'e-' + Math.random(), ...over }, null, { 'x-channel-key': c.secret });
  const noStock = await ord({ qty: 5 });
  assert.equal(noStock.status, 409, 'مخزون لا يكفي');
  const noStockBody = await noStock.json();
  assert.equal(noStockBody.stock, undefined, 'الرصيد الدقيق لا يخرج لطالب القناة — خصوصية المتسوق');
  assert.doesNotMatch(noStockBody.error, /\d/, 'لا أرقام مخزون في نص الرفض الخارجي');
  assert.equal((await ord({ governorate: 'سيبيريا' })).status, 400, 'محافظة غير مدعومة');
  assert.equal((await ord({ phone: '123' })).status, 400, 'هاتف غير صالح');
  assert.equal((await ord({ qty: 0 })).status, 400, 'كمية صفر');
  assert.equal((await ord({ productId: 'prd_nope' })).status, 404, 'منتج غير موجود');
  assert.equal((await ord({ addressDetails: '' })).status, 400, 'بلا عنوان تفصيلي مرفوض — أوردر القناة يشترطه');
  assert.equal((await ord({ addressDetails: 'x'.repeat(501) })).status, 400, 'عنوان أطول من 500 مرفوض');
  assert.equal((await ord({ paymentMethod: 'card' })).status, 400, 'غير الدفع عند الاستلام مرفوض صراحةً');
  assert.equal((await ord({ notes: 'x'.repeat(1001) })).status, 400, 'ملاحظات أطول من 1000 مرفوضة');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders.orders.length, 0, 'لا أوردر من المدخلات المرفوضة');
});

test('أوردر بمحادثة غير موجودة أو لقناة أخرى: 404 بلا أي أثر، وإعادة الحدث لا تضيف شيئًا (blocker مراجعة 18)', async () => {
  const s = await signup('ch20@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'شاحن', price: 300, stock: 50 }, s.token)).json();
  const c1 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق1' }, s.token)).json();
  const c2 = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق2' }, s.token)).json();
  const ord = (c, over) => post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'شارع 1', ...over }, null, { 'x-channel-key': c.secret });
  const counts = async () => ({
    orders: (await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders.length,
    convs: (await (await get(`/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json()).conversations.length,
    stock: (await (await get(`/api/tenants/${s.tenantId}/products`, s.token)).json()).products[0].stock,
  });
  const before0 = await counts();
  // محادثة غير موجودة: 404 بلا أوردر/رسالة/محادثة/خصم مخزون
  assert.equal((await ord(c1, { eventId: 'cv-none', conversationId: 'cnv_none' })).status, 404);
  assert.deepEqual(await counts(), before0, 'لا أي أثر من المحاولة الفاشلة');
  // إعادة نفس الحدث: 404 ثانية بلا أوردر يتيم إضافي (كان الblocker: كل إعادة تضيف أوردرًا)
  assert.equal((await ord(c1, { eventId: 'cv-none', conversationId: 'cnv_none' })).status, 404);
  assert.deepEqual(await counts(), before0, 'الإعادة لا تضيف شيئًا');
  // محادثة قناة أخرى: 404 موحد بلا أثر
  const msg = await (await post(c1.channel.endpoint, { customerName: 'ز', body: 'مرحبا', eventId: 'm1' }, null, { 'x-channel-key': c1.secret })).json();
  const before1 = await counts();
  assert.equal((await ord(c2, { eventId: 'cv-x', conversationId: msg.conversationId })).status, 404);
  assert.deepEqual(await counts(), before1, 'لا حقن في محادثة قناة أخرى ولا أوردر');
  // المحادثة الصحيحة لهذه القناة تعمل: الأوردر ينجح والملخص يظهر فيها
  const ok = await (await ord(c1, { eventId: 'cv-ok', conversationId: msg.conversationId })).json();
  assert.equal(ok.conversationId, msg.conversationId, 'نفس المحادثة القائمة');
  const msgs = await (await get(`/api/tenants/${s.tenantId}/inbox/conversations/${msg.conversationId}/messages`, s.token)).json();
  assert.ok(msgs.messages.some((m) => m.body.includes('طلب جديد')), 'ملخص الأوردر في المحادثة');
  const after1 = await counts();
  assert.equal(after1.orders, before1.orders + 1);
  assert.equal(after1.stock, before1.stock, 'لا خصم مخزون قبل التأكيد');
});

test('سقف 30/ساعة صلب تحت التزامن: 45 حدثًا متزامنًا ينتج 30 أوردرًا بالضبط (040 قفل استشاري)', async () => {
  const s = await signup('ch21@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'ساعة', price: 900, stock: 100 }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ضغط' }, s.token)).json();
  const results = await Promise.all(Array.from({ length: 45 }, (_, i) =>
    post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'ع' + i, phone: '01012345678', governorate: 'الجيزة', addressDetails: 'عنوان ' + i, eventId: 'cap-' + i }, null, { 'x-channel-key': c.secret })));
  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((x) => x === 201).length, 30, 'السقف يسمح بـ30 بالضبط');
  assert.equal(statuses.filter((x) => x === 429).length, 15, 'الباقي 429');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders.orders.length, 30, 'لا تجاوز للسقف تحت التزامن');
});

test('أوردر قناة بتحويل يدوي (042): awaiting_verification والمرجع ادعاء فقط، والقناة لا تستطيع التحقق', async () => {
  const s = await signup('ch23@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'محفظة', price: 250, stock: 8 }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'دفع' }, s.token)).json();
  const r = await post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'الإسكندرية', addressDetails: 'سموحة، شارع فوزي', paymentMethod: 'vodafone_cash', paymentReference: 'TXN-999', paymentStatus: 'verified', eventId: 'pay-1' }, null, { 'x-channel-key': c.secret });
  assert.equal(r.status, 201);
  const out = await r.json();
  assert.equal(out.order.paymentMethod, 'vodafone_cash');
  assert.equal(out.order.paymentStatus, 'awaiting_verification', 'القناة لا تفرض verified — حقل paymentStatus المُرسل مُتجاهل');
  const list = (await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders[0];
  assert.equal(list.paymentReference, 'TXN-999', 'المرجع مسجل كادعاء يراجعه المالك');
  // لا مسار قناة للتحقق: طلب بمفتاح القناة بدل جلسة المالك ⇒ 401
  assert.equal((await post(`/api/tenants/${s.tenantId}/orders/${out.order.id}/payment`, { action: 'verify' }, null, { 'x-channel-key': c.secret })).status, 401);
});

test('محرف NUL في حقول القناة (رسالة أو أوردر): 400 نظيف لا 500 (مراجعة 20)', async () => {
  const s = await signup('ch24@x.com');
  const prod = await (await post(`/api/tenants/${s.tenantId}/products`, { title: 'م', price: 100, stock: 5 }, s.token)).json();
  const c = await (await post(`/api/tenants/${s.tenantId}/channels`, { name: 'ق' }, s.token)).json();
  assert.equal((await post(c.channel.endpoint, { body: 'a\u0000b', eventId: 'n1' }, null, { 'x-channel-key': c.secret })).status, 400, 'رسالة بـNUL مرفوضة');
  assert.equal((await post(c.channel.endpoint, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'عميل', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'a\u0000b', eventId: 'n2' }, null, { 'x-channel-key': c.secret })).status, 400, 'أوردر بـNUL مرفوض');
  const orders = await (await get(`/api/tenants/${s.tenantId}/orders`, s.token)).json();
  assert.equal(orders.orders.length, 0, 'لا أوردر من نص مرفوض');
});

test('دالة channel_order_create لا تعمل بلا سياق قناة صالح، وجدول الشحن مطابق لـconfig', async () => {
  await assert.rejects(
    pools.appPool.query("select channel_order_create('prd_x', 1, 'عميل', '01012345678', 'القاهرة', 'شارع 1', null, null, null, null, null, null)"),
    /42501|channel context/i, 'بلا سياق قناة موقّع ⇒ رفض');
  // نتيجة الدالة المباشرة بلا رصيد مخزون دقيق حتى لمن يملك سياق قناة (مراجعة 20):
  // جسّ الكمية لا يقرأ الرصيد من الدالة، والـHTTP يمرّر نفس الرسالة النظيفة
  const s2 = await signup('ch22@x.com');
  const p2 = await (await post(`/api/tenants/${s2.tenantId}/products`, { title: 'م', price: 100, stock: 1 }, s2.token)).json();
  const c2 = await (await post(`/api/tenants/${s2.tenantId}/channels`, { name: 'ق' }, s2.token)).json();
  const raw = (await pools.authPool.query('select issue_channel_context($1,$2) as ctx', [c2.channel.id, c2.secret])).rows[0].ctx;
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await cc.query("select set_config('app.user_id','',true), set_config('app.tenant_id',$1,true), set_config('app.is_platform','off',true), set_config('app.tenant_sig',$2,true), set_config('app.session_hash','',true), set_config('app.channel_id',$3,true)",
      [s2.tenantId, raw.slice(raw.indexOf(':') + 1), c2.channel.id]);
    // 045: المحادثة إلزامية في التوقيع الجديد (12 وسيطة — 052 أضاف مقبض المتسوّق) لربط تأكيد العميل
    const convId = (await pools.adminPool.query(
      "insert into conversations (id, tenant_id, channel, customer_name, channel_id) values ($1,$2,'webhook','عميل',$3) returning id",
      ['cnv_test_' + Date.now(), s2.tenantId, c2.channel.id])).rows[0].id;
    const noConv = await cc.query("select channel_order_create($1, 5, 'عميل', '01012345678', 'القاهرة', 'شارع 1', null, null, null, null, null, null) as o", [p2.product.id]);
    assert.equal(noConv.rows[0].o.status404, true, 'بلا محادثة مملوكة للقناة ⇒ 404');
    const r = await cc.query("select channel_order_create($1, 5, 'عميل', '01012345678', 'القاهرة', 'شارع 1', null, null, null, null, $2, null) as o", [p2.product.id, convId]);
    assert.equal(r.rows[0].o.status409, true);
    assert.equal('stock' in r.rows[0].o, false, 'لا مفتاح stock في نتيجة الدالة نفسها');
    await cc.query('rollback');
  } finally { cc.release(); }
  const { SHIPPING_TABLE } = await import('../src/config.mjs');
  const rows = (await pools.adminPool.query('select governorate, price::float8 as price, status from shipping_rates')).rows;
  const sqlTable = Object.fromEntries(rows.map((r) => [r.governorate, { price: r.price, status: r.status }]));
  assert.deepEqual(sqlTable, SHIPPING_TABLE, 'جدول shipping_rates في SQL مطابق لمصدر JS — لا انحراف');
});
