import{fixtureDatabaseDir}from'./fixture-database.mjs';
// ترقية 058 فوق قاعدة 037..057 «متسخة» فعلًا (مراجعة 35): ما قبل 058 كان كل POST
// مساعد-بيع يضيف صفًا جديدًا، فيوجد عمليًا تكرار لنفس (محادثة،رسالة) وأكثر من مسودة
// مفتوحة عبر رسائل. الترحيل يجب أن يسوّي البيانات القائمة حتميًا داخل الملف نفسه —
// لا تنظيف يدوي — ثم يفرض القيدين. يبني الاختبار نسخة مصدر بلا 058، يزرع الأشكال
// المتسخة عبر خادمها، ثم يقلع بالمصدر الحقيقي fresh:false كما يحدث في الترقية الفعلية.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, rm, symlink, mkdir } from 'node:fs/promises';

const PG_DIR = fixtureDatabaseDir();
const STAGE = fixtureDatabaseDir();

async function build057Stage() {
  await rm(STAGE, { recursive: true, force: true });
  await mkdir(STAGE, { recursive: true });
  await cp(new URL('../src', import.meta.url).pathname, STAGE + '/src', { recursive: true });
  await cp(new URL('../migrations', import.meta.url).pathname, STAGE + '/migrations', { recursive: true });
  await cp(new URL('../package.json', import.meta.url).pathname, STAGE + '/package.json');
  await rm(STAGE + '/migrations/058_sales_quote_lifecycle.sql', { force: true }); // مخطط ما قبل 058
  await symlink(new URL('../../../node_modules', import.meta.url).pathname, STAGE + '/node_modules', 'dir');
}

async function seedDirty() {
  process.env.PG_PORT = '5623';
  process.env.PG_DATA_DIR = PG_DIR;
  const { bootDb } = await import(STAGE + '/src/db.mjs');
  const { Repo } = await import(STAGE + '/src/repo.mjs');
  const { createApp } = await import(STAGE + '/src/server.mjs');
  const pools = await bootDb({ fresh: true, owner: true });
  const adm = pools.adminPool;
  const server = createApp(new Repo(pools), { rateLimitMax: 1000000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (m, p, b, h = {}) => {
    const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b ? JSON.stringify(b) : undefined });
    return [r.status, await r.json().catch(() => ({}))];
  };
  const A = (await call('POST', '/api/signup', { email: 'dirty058@x.test', password: 'test-only-password', businessName: 'X' }))[1];
  const TA = '/api/tenants/' + A.tenantId;
  const auth = { authorization: 'Bearer ' + A.token };
  const prod = (await call('POST', TA + '/products', { title: 'تيشيرت قطني', price: 350, stock: 5 }, auth))[1];
  const chr = (await call('POST', TA + '/channels', { name: 'w' }, auth))[1];
  const ib = (body, ev, who) => call('POST', '/api/channels/' + chr.channel.id + '/inbound',
    { customerName: 'عميل', body, eventId: ev, externalParticipant: who, sender: who }, { 'x-channel-key': chr.secret });
  await ib('عايز تيشيرت قطني ×2', 'd058-1', 'wa_1');
  await new Promise((r) => setTimeout(r, 20));
  await ib('بلاش قطعة واحدة', 'd058-2', 'wa_1'); // رسالة أحدث في المحادثة نفسها
  await ib('عايز تيشيرت', 'd058-3', 'wa_2'); // محادثة ثانية نظيفة
  const convs = await adm.query('select id from conversations order by created_at');
  const msgs = await adm.query('select id, conversation_id from inbox_messages order by created_at, id');
  const c1 = convs.rows[0].id, c2 = convs.rows[1].id;
  const m1 = msgs.rows.filter((m) => m.conversation_id === c1)[0].id;
  const m2 = msgs.rows.filter((m) => m.conversation_id === c1)[1].id;
  const m3 = msgs.rows.find((m) => m.conversation_id === c2).id;
  const pid = prod.product?.id || prod.id;
  const ins = (id, conv, msg, price, ts) => adm.query(
    `insert into sales_quotes (id, tenant_id, conversation_id, message_id, product_id, qty, unit_price, shipping, total, missing_fields, source, created_at)
     values ($1,$2,$3,$4,$5,1,$6::numeric,30,$6::numeric+30,'{}','sales-assist-mock',$7)`, [id, A.tenantId, conv, msg, pid, price, ts]);
  // تكرارات نفس الرسالة بلقطات كتالوج مختلفة (السعر تغيّر بين مسودتين) — شكل المراجع الدقيق
  await ins('sq_old_v1', c1, m1, 350, '2026-11-20T10:00:00Z');
  await ins('sq_old_v2', c1, m1, 400, '2026-11-20T10:01:00Z');
  await ins('sq_new_v1', c1, m2, 350, '2026-11-21T10:00:00Z');
  await ins('sq_new_v2', c1, m2, 400, '2026-11-21T10:01:00Z');
  await ins('sq_new_v3', c1, m2, 450, '2026-11-21T10:02:00Z');
  await ins('sq_c2_only', c2, m3, 350, '2026-11-21T11:00:00Z');
  await new Promise((r) => server.close(r));
  await pools.stop();
  return { c1, c2, token: A.token, tenantId: A.tenantId };
}

after(async () => {
  await rm(STAGE, { recursive: true, force: true });
});

test('ترقية 058 فوق بيانات متسخة: تنجح وتسوّي حتميًا مع حفظ السجل المعنوي', async () => {
  await rm(PG_DIR, { recursive: true, force: true });
  await build057Stage();
  const { c1, token, tenantId } = await seedDirty();

  // الإقلاع بالمصدر الحقيقي فوق القاعدة المتسخة — قبل الإصلاح كان يفشل ببناء الفريد.
  process.env.PG_PORT = '5624';
  const { bootDb } = await import('../src/db.mjs');
  const { Repo } = await import('../src/repo.mjs');
  const { createApp } = await import('../src/server.mjs');
  const pools = await bootDb({ fresh: false, owner: true });
  const adm = pools.adminPool;

  // الناجي من كل (محادثة،رسالة) هو الأحدث — أ freshest لقطة كتالوج، لا القديمة
  const ids = (await adm.query('select id from sales_quotes order by id')).rows.map((r) => r.id);
  assert.deepEqual(ids, ['sq_c2_only', 'sq_new_v3', 'sq_old_v2']);
  const perMsg = await adm.query('select conversation_id, message_id, count(*) n from sales_quotes group by 1,2 having count(*) > 1');
  assert.equal(perMsg.rows.length, 0, 'لا تكرار متبقٍ لنفس الرسالة');

  // اللقطات الأقدم المختلفة محفوظة صراحة في prior_snapshots مرتبة زمنيًا — لا معنى يُفقد بصمت
  const snaps = Object.fromEntries((await adm.query('select id, prior_snapshots from sales_quotes')).rows.map((r) => [r.id, r.prior_snapshots]));
  assert.deepEqual(snaps.sq_old_v2.map((s) => [s.id, Number(s.unit_price)]), [['sq_old_v1', 350]]);
  assert.deepEqual(snaps.sq_new_v3.map((s) => [s.id, Number(s.unit_price)]), [['sq_new_v1', 350], ['sq_new_v2', 400]]);
  assert.deepEqual(snaps.sq_c2_only, [], 'الصف النظيف بلا لقطات سابقة');

  // السجل المعنوي محفوظ: مسودة الرسالة الأقدم superseded لا محذوفة، والأحدث مفتوحة
  const st = Object.fromEntries((await adm.query('select id, status from sales_quotes')).rows.map((r) => [r.id, r.status]));
  assert.equal(st.sq_old_v2, 'superseded');
  assert.equal(st.sq_new_v3, 'open');
  assert.equal(st.sq_c2_only, 'open'); // المحادثة النظيفة لم تُمس
  const openPerConv = await adm.query("select conversation_id, count(*) n from sales_quotes where status='open' group by 1");
  assert.ok(openPerConv.rows.every((r) => r.n === '1'), 'مسودة مفتوحة واحدة بالضبط لكل محادثة');

  // القيدان قائمان بعد التسوية
  const idx = (await adm.query("select indexname from pg_indexes where tablename='sales_quotes'")).rows.map((r) => r.indexname);
  assert.ok(idx.includes('sales_quotes_conv_message_uq') && idx.includes('sales_quotes_one_open'));

  // الخادم الحقيقي يعمل فوق القاعدة المرقّاة: قائمة المسودات تعرض الحالات
  const server = createApp(new Repo(pools), { rateLimitMax: 1000000 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const lst = await (await fetch(`${base}/api/tenants/${tenantId}/inbox/conversations/${c1}/sales-quotes`, { headers: { authorization: 'Bearer ' + token } })).json();
  assert.deepEqual(lst.quotes.map((q) => q.status).sort(), ['open', 'superseded']);

  await new Promise((r) => server.close(r));
  await pools.stop();
});
