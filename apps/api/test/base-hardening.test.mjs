import{fixtureDatabaseDir}from'./fixture-database.mjs';
// تشديد القاعدة N1-N5 (ثلاث جولات): سباق الإكمال المتأخر، منح trial بكاسر تيار يحيل للمراجعة،
// دور مصادقة لا يقرأ هاشًا ولا يسك جلسة ولا يعيد تعيينًا أعمى (لف scrypt داخل bcrypt)،
// استرداد ذرّي بخطوة واحدة بلا فخ مفاتيح ولا تكرار، ودور تطبيق بلا كتابة رصيد/دفتر/عمليات/شحنات،
// وسلطة دوال definer من session_user لا من متغيرات جلسة قابلة للتزوير (طوبولوجيا r2probe/r2race2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT ||= '5451';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb, withCtx } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { MockArabicProvider } = await import('../src/providers/ai.mjs');

let pools, repo, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());
const ADMIN = { id: 'op-probe', is_platform_admin: true };
// توقيع مستأجر حقيقي (جلسة + عضوية) للنداءات المباشرة على repo — نفس ما يفعله middleware
const sigU = async (s) => ({ id: s.userId, sigTenant: s.tenantId, tenantSig: await repo.issueTenantContext(s.token, s.tenantId), _sessionHash: tokenHash(s.token) });
const sigOf = (s) => repo.issueTenantContext(s.token, s.tenantId);
const sigCtxOf = async (s) => ({ userId: s.userId, tenantSig: await repo.issueTenantContext(s.token, s.tenantId), sessionHash: tokenHash(s.token) });
const balance = async (tenantId) =>
  (await pools.adminPool.query('select coalesce(sum(remaining),0)::float8 b from credit_batches where tenant_id=$1', [tenantId])).rows[0].b;
const opStatus = async (key) =>
  (await pools.adminPool.query('select status from operations where idempotency_key=$1', [key])).rows[0]?.status;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  server = createApp(repo, { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

// يبوّب المزود على بوابة: يُعلم عند الدخول وينتظر الإفراج — يصنع نافذة السباق الحقيقية
const gated = (method) => {
  const orig = MockArabicProvider.prototype[method];
  let release, entered;
  const gate = new Promise((r) => (release = r));
  const enteredP = new Promise((r) => (entered = r));
  MockArabicProvider.prototype[method] = async function (...args) { entered(); await gate; return orig.apply(this, args); };
  return { release, enteredP, restore: () => { MockArabicProvider.prototype[method] = orig; } };
};
const backdate = (key) => pools.adminPool.query(
  "update operations set lease_expires_at = now() - interval '1 minute', created_at = now() - interval '30 minutes' where idempotency_key=$1", [key]);

test('N1: إكمال كابشن متأخر بعد المطابقة يُهمل — لا نتيجة مجانية والحالة تبقى failed_refunded', async () => {
  const s = await signup('n1a@x.com');
  const g = gated('generateCaption');
  try {
    const respP = post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 100, idempotencyKey: 'n1k1' }, s.token);
    await g.enteredP; // الخصم تم والمزود عالق — نافذة الانقطاع الظاهرة للمطابق
    assert.equal(await balance(s.tenantId), 19.8, 'خصم 0.2 تم قبل التوليد');
    await backdate('n1k1');
    const rec = await repo.reconcileStuckOperations(ADMIN, { olderThanMinutes: 15 });
    assert.equal(rec.resolved.length, 1);
    assert.equal(rec.resolved[0].refundedPoints, 0.2);
    assert.equal(await balance(s.tenantId), 20, 'المطابقة استردت الخصم');
    g.release();
    const resp = await respP;
    const body = await resp.json();
    assert.equal(resp.status, 409, 'النتيجة المتأخرة لا تُسلَّم');
    assert.ok(!body.caption, 'لا كابشن مجاني بعد الاسترداد');
    assert.equal(await opStatus('n1k1'), 'failed_refunded', 'الحالة لا تنقلب إلى completed بعد الاسترداد');
    assert.equal(await balance(s.tenantId), 20, 'لا إعادة خصم ولا فقدان للتعويض');
  } finally { g.release(); g.restore(); }
});

test('N1: إكمال خطة متأخر بعد المطابقة يُجهض المعاملة — لا خطة تُدرج بعد الاسترداد', async () => {
  const s = await signup('n1b@x.com');
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي', price: 500, stock: 10 }, s.token);
  const g = gated('generateWeeklyPlan');
  try {
    const respP = post(`/api/tenants/${s.tenantId}/plans`, { weekStart: (((d)=>(d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7)),d.toISOString().slice(0,10)))(new Date())), idempotencyKey: 'n1k2' }, s.token);
    await g.enteredP;
    await backdate('n1k2');
    const rec = await repo.reconcileStuckOperations(ADMIN, { olderThanMinutes: 15 });
    assert.equal(rec.resolved.length, 1);
    g.release();
    const resp = await respP;
    assert.equal(resp.status, 409, 'الخطة المتأخرة لا تُسلَّم بعد الاسترداد');
    assert.equal(await opStatus('n1k2'), 'failed_refunded');
    const plans = await pools.adminPool.query('select count(*)::int c from content_plans where idempotency_key=$1', ['n1k2']);
    assert.equal(plans.rows[0].c, 0, 'لا صف خطة يتيم بلا خصم');
    assert.equal(await balance(s.tenantId), 20, 'الرصيد كامل بعد الاسترداد');
  } finally { g.release(); g.restore(); }
});

test('N2: complete_signup لا يقبل نقاطًا من المتصل، ومنحة واحدة لكل مستخدم، وحساب طازج فقط', async () => {
  const s = await signup('n2@x.com');
  // التوقيعات القديمة (بنقاط المتصل أو بلا جلسة) لم تعد موجودة
  await assert.rejects(
    pools.authPool.query('select complete_signup($1,$2,$3,$4,$5,$6,$7)', [s.userId, 'ten_x', 'x', ['assistant'], 'bat_x', 100, 365]),
    /does not exist/);
  await assert.rejects(
    pools.authPool.query('select complete_signup($1,$2,$3,$4,$5)', [s.userId, 'ten_x2', 'x', ['assistant'], 'bat_x2']),
    /does not exist/);
  // إعادة المنحة لنفس المستخدم بنشاط جديد (شكل استغلال المسبار)
  await assert.rejects(
    pools.authPool.query('select complete_signup($1,$2,$3,$4,$5,$6)', [s.userId, 'ten_y', 'y', ['assistant'], 'bat_y', 'tok_y']),
    /trial grant already used/);
  const m = await pools.adminPool.query('select count(*)::int c from memberships where user_id=$1', [s.userId]);
  assert.equal(m.rows[0].c, 1, 'لا عضويات مالك إضافية لنفس المستخدم');
  const extra = await pools.adminPool.query("select count(*)::int c from credit_batches where tenant_id in ('ten_x','ten_x2','ten_y')");
  assert.equal(extra.rows[0].c, 0, 'لا دفعات سُكت من الاستدعاءات المرفوضة');
  // مستخدم مصطنع طازج عبر دور المصادقة: يُسك بالثوابت المفروضة 20 نقطة/90 يومًا فقط، وتُسك جلسته داخل الدالة
  await pools.authPool.query("insert into users (id, email, password_hash) values ('usr_fake', 'fake@x.com', 'x')");
  await pools.authPool.query("select complete_signup('usr_fake', 'ten_fake', 'مصطنع', array['assistant'], 'bat_fake', 'tok_fake')");
  const b = await pools.adminPool.query("select points::float8 p, remaining::float8 r, (expires_at is null) noexp from credit_batches where id='bat_fake'");
  assert.equal(b.rows[0].p, 20, 'النقاط ثابت مفروض لا باراميتر متصل');
  assert.equal(b.rows[0].r, 20);
  assert.equal(b.rows[0].noexp, true, '053: منحة التجربة بلا انتهاء — تفضيل المالك المصرّح');
  const ses = await pools.adminPool.query("select count(*)::int c from sessions where token='tok_fake' and user_id='usr_fake'");
  assert.equal(ses.rows[0].c, 1, 'الجلسة الأولى تُسك داخل الدالة');
  // إعادة استخدام مستخدم قائم بعضوية (شكل المسبار reuse) مرفوض
  await assert.rejects(
    pools.authPool.query("select complete_signup($1,'ten_re','biz2',array['inbox'],$2,$3)", [s.userId, 'bat_re', 'tok_re']),
    /trial grant already used/);
  // حساب قديم (أُعيد تاريخه) مرفوض حتى بلا عضويات
  await pools.authPool.query("insert into users (id, email, password_hash) values ('usr_old', 'old@x.com', 'x')");
  await pools.adminPool.query("update users set created_at = now() - interval '1 hour' where id = 'usr_old'");
  await assert.rejects(
    pools.authPool.query("select complete_signup('usr_old', 'ten_old', 'قديم', array['assistant'], 'bat_old', 'tok_old')"),
    /freshly created/);
});

test('N3: دور المصادقة لا يقرأ الهاشات ولا يسك جلسات ولا يكتب إلا عبر دوال التحقق', async () => {
  const s = await signup('n3@x.com');
  // شكل المسبار: قراءة الهاش ثم تغيير كلمة السر به — القراءة نفسها مسحوبة الآن
  await assert.rejects(
    pools.authPool.query('select id, password_hash from users where id = $1', [s.userId]),
    /permission denied/, 'لا قراءة لعمود password_hash');
  await assert.rejects(
    pools.authPool.query("update users set password_hash = 'pwned' where id = $1", [s.userId]),
    /permission denied/, 'لا UPDATE مباشر على كلمات السر');
  await assert.rejects(
    pools.authPool.query("update users set must_change_password = false where id = $1", [s.userId]),
    /permission denied/);
  // سك جلسات مباشر (شكل المسبار: امتيازات جلسة كاملة) مسحوب بالكامل
  await assert.rejects(
    pools.authPool.query("insert into sessions (token, user_id, expires_at) values ('tok_pwn', $1, now() + interval '7 days')", [s.userId]),
    /permission denied/, 'لا INSERT جلسات لدور المصادقة');
  await assert.rejects(
    pools.authPool.query("update sessions set revoked_at = null where user_id = $1", [s.userId]),
    /permission denied/, 'لا UPDATE جلسات');
  await assert.rejects(
    pools.authPool.query("delete from sessions where user_id = $1", [s.userId]),
    /permission denied/, 'لا DELETE جلسات');
  // التوقيع القديم ثلاثي الوسائط (يستقبل هاشات) لم يعد موجودًا
  await assert.rejects(
    pools.authPool.query("select change_password($1, 'bogus-hash', 'new-hash')", [s.userId]),
    /does not exist/);
  // الجديد رباعي الوسائط بكلمات سر نصية: الحالية الخاطئة ترفض
  const wrong = await pools.authPool.query("select change_password($1, 'not-the-password', 'newpassword1', 'tok_wrong') as ok", [s.userId]);
  assert.equal(wrong.rows[0].ok, false, 'كلمة حالية خاطئة ترفض الكتابة');
  const noSes = await pools.adminPool.query("select count(*)::int c from sessions where token='tok_wrong'");
  assert.equal(noSes.rows[0].c, 0, 'رفض التغيير لا يسك جلسة');
  // المسار الطبيعي سليم: تغيير بالحالية ثم دخول بالجديدة ورفض القديمة
  const ch = await post('/api/account/password', { currentPassword: 'password123', newPassword: 'newpassword1' }, s.token);
  assert.equal(ch.status, 200);
  const oldLogin = await post('/api/login', { email: 'n3@x.com', password: 'password123' });
  assert.equal(oldLogin.status, 401, 'القديمة لا تعمل بعد التغيير');
  const newLogin = await post('/api/login', { email: 'n3@x.com', password: 'newpassword1' });
  assert.equal(newLogin.status, 200, 'الجديدة تعمل');
});

test('N4: تحقق الاسترداد الفاشل لا يحجز المفتاح — استرداد صالح لاحق بنفس المفتاح ينجح', async () => {
  const s = await signup('n4@x.com');
  // عملية خصم حقيقية معلقة (بلا إكمال) عبر المسار الداخلي نفسه
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: 'n4k1', payloadHash: 'h1', operation: { kind: 'caption' } });
  assert.ok(!d.error, 'خصم ناجح: ' + JSON.stringify(d));
  assert.equal(await balance(s.tenantId), 19.8);
  // المحاولة الفاشلة أولًا بهدف مفقود (شكل الاستغلال: المفتاح كان يُحجز ويُرتكب)
  const bad = await repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:k4', refundOf: 'missing-op' }, null, await sigCtxOf(s));
  console.error('[N4] bad refund ->', JSON.stringify(bad));
  assert.equal(bad.error, 404);
  // الاسترداد الصالح اللاحق بنفس المفتاح: كان يصطدم بـ duplicate ويبلّغ نجاحًا زائفًا بلا رصيد
  const good = await repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:k4', refundOf: 'n4k1' }, null, await sigCtxOf(s));
  console.error('[N4] good refund ->', JSON.stringify(good));
  assert.equal(good.ok, true, 'لا فخ مفاتيح — الاسترداد الصالح يمر');
  assert.equal(good.refundedPoints, 0.2);
  assert.equal(await balance(s.tenantId), 20, 'التعويض وصل فعلًا');
  assert.equal(await opStatus('n4k1'), 'failed_refunded');
  // عملية مكتملة (سُلّمت) لا تُسترد
  const cap = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'كاب', price: 50, idempotencyKey: 'n4k2' }, s.token);
  assert.equal(cap.status, 200);
  const completed = await repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:k5', refundOf: 'n4k2' }, null, await sigCtxOf(s));
  console.error('[N4] completed refund ->', JSON.stringify(completed));
  assert.equal(completed.error, 409, 'المكتمل لا يُسترد — التسليم حدث بالفعل');
});

test('N4: المطابق يلتقط العمليات failed_suspended ويستردها (مسار مشغّل للحالة المعلقة)', async () => {
  const s = await signup('n4b@x.com');
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: 'n4k3', payloadHash: 'h3', operation: { kind: 'caption' } });
  assert.ok(!d.error);
  await pools.adminPool.query("update operations set status = 'failed_suspended' where idempotency_key = 'n4k3'");
  const rec = await repo.reconcileStuckOperations(ADMIN, { olderThanMinutes: 15 });
  assert.equal(rec.resolved.length, 1, 'failed_suspended تُلتقط وتُسوّى');
  assert.equal(await opStatus('n4k3'), 'failed_refunded');
  assert.equal(await balance(s.tenantId), 20);
});

test('N5: دور التطبيق لا يكتب على الرصيد/الدفتر/العمليات/الشحنات إطلاقًا — أشكال r2probe مسدودة', async () => {
  const s = await signup('n5@x.com');
  const ctx = { userId: s.userId, tenantId: s.tenantId, tenantSig: await sigOf(s), sessionHash: tokenHash(s.token) };
  const blocked = (sql, params = []) =>
    assert.rejects(withCtx(pools.appPool, ctx, (c) => c.query(sql, params)), /permission denied|must be owner/);
  // سك دفعة مباشر / رفع remaining / points / extends / delete / truncate
  await blocked("insert into credit_batches(id,tenant_id,points,remaining,kind,expires_at) values('mint1',$1,1000,1000,'topup',now()+interval '90 days')", [s.tenantId]);
  await blocked('update credit_batches set remaining = remaining + 50 where tenant_id=$1', [s.tenantId]);
  await blocked('update credit_batches set points = points + 500 where tenant_id=$1', [s.tenantId]);
  await blocked("update credit_batches set expires_at = now() + interval '10 years' where tenant_id=$1", [s.tenantId]);
  await blocked('delete from credit_batches where tenant_id=$1', [s.tenantId]);
  await blocked('truncate credit_batches');
  await blocked("insert into ledger_entries(tenant_id,batch_id,action_key,points,idempotency_key) values($1,'x','x',-999,'zz1')", [s.tenantId]);
  await blocked('update ledger_entries set points = 0 where tenant_id=$1', [s.tenantId]);
  await blocked('delete from ledger_entries where tenant_id=$1', [s.tenantId]);
  await blocked("update operations set status='charged' where tenant_id=$1", [s.tenantId]);
  await blocked('delete from operations where tenant_id=$1', [s.tenantId]);
  await blocked('alter table credit_batches disable trigger trg_credit_batches_no_inflate');
  // شكل r2probe: إدراج شحنة "معتمدة" مباشرة — topups كلها مسحوبة من دور التطبيق
  await blocked("insert into topups(id,tenant_id,points,status) values('tp1',$1,5000,'approved')", [s.tenantId]);
  await blocked("update topups set status='approved' where tenant_id=$1", [s.tenantId]);
  // دوال السك المستبدَلة لم تعد موجودة — لا استدعاء بـ GUC مزيّف
  await assert.rejects(
    withCtx(pools.appPool, { userId: s.userId, tenantId: s.tenantId, isPlatform: true }, (c) =>
      c.query("select insert_topup_batch('nope','b9')")), /does not exist/);
  await assert.rejects(
    withCtx(pools.appPool, ctx, (c) => c.query("select insert_refund_batch($1,'op-1','rb0','sys:refund:x0')", [s.tenantId])), /does not exist/);
  // قرار الشحنة: سلطة session_user — دور التطبيق يُرفض حتى مع is_platform=on مزيّفة
  await assert.rejects(
    withCtx(pools.appPool, { userId: s.userId, tenantId: s.tenantId, isPlatform: true }, (c) =>
      c.query("select decide_topup('tp1','approved','me','tb1')")), /permission denied|role not authorized/);
  // ولا قراءة/كتابة على حراس الضبط
  await assert.rejects(withCtx(pools.appPool, ctx, (c) => c.query("update app_settings set value='999' where key='trial_rate_cap'")), /permission denied/);
  assert.equal(await balance(s.tenantId), 20, 'لا نقطة سُكت أو ضُخمت');
});

test('N5: refund_operation ذرّية — التكرار null بلا أثر، والمبلغ من الصف المقفل فقط (شكل r2probe)', async () => {
  const s = await signup('n5b@x.com');
  const ctx = { userId: s.userId, tenantId: s.tenantId, tenantSig: await sigOf(s), sessionHash: tokenHash(s.token) };
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: 'n5op1', payloadHash: 'h', operation: { kind: 'caption' } });
  assert.ok(!d.error);
  assert.equal(await balance(s.tenantId), 19.8);
  // ثلاث محاولات متتالية بمفاتيح دفعات مختلفة (شكل المسبار): واحدة فقط تسك
  const call = (k) => withCtx(pools.appPool, ctx, (c) =>
    c.query('select refund_operation($1,$2,$3,$4,$5)::float8 as a', [s.tenantId, 'n5op1', 'rb_' + k, 'sys:refund:n5' + k, 'probe']).then((r) => r.rows[0].a));
  assert.equal(await call(1), 0.2, 'الأولى تسك بالمبلغ المجمّد');
  assert.equal(await call(2), null, 'الثانية null بلا أثر');
  assert.equal(await call(3), null, 'الثالثة null بلا أثر');
  assert.equal(await balance(s.tenantId), 20, 'تعويض واحد فقط');
  assert.equal(await opStatus('n5op1'), 'failed_refunded');
  const rb = await pools.adminPool.query("select count(*)::int c from credit_batches where kind='refund' and tenant_id=$1", [s.tenantId]);
  assert.equal(rb.rows[0].c, 1, 'دفعة استرداد واحدة هيكليًا');
});

test('N5: سباق استرداد×2+إكمال حقيقي — فائز واحد، لا مضاعفة، لا عالق (شكل r2race2)', async () => {
  const s = await signup('n5c@x.com');
  let both = 0, dbl = 0, stuck = 0, compTrue = 0;
  const N = 20;
  // سياق الإكمال موقّع (tenantSig+sessionHash) — بلا توقيع ترفض complete_operation منذ 027
  // وكان الخطأ يُبتلع في catch فيمر السباق بلا جهة إكمال أصلًا (مراجعة 37).
  const signedCtx = { userId: s.userId, tenantId: s.tenantId, tenantSig: await sigOf(s), sessionHash: tokenHash(s.token) };
  const ctxA = await sigCtxOf(s), ctxB = await sigCtxOf(s);
  for (let i = 0; i < N; i++) {
    const k = 'r3race' + i;
    const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: k, payloadHash: 'h', operation: { kind: 'caption' } });
    assert.ok(!d.error, 'خصم: ' + JSON.stringify(d));
    // دوال مؤجلة: الإطلاق يحدث عند النداء لا قبل الترتيب — تناوب حقيقي في ترتيب الإطلاق
    // (إعادة ترتيب مصفوفة وعود بدأت بالفعل لا تغيّر ترتيب الإطلاق — مراجعة 38)
    const launchComp = () => withCtx(pools.appPool, signedCtx, (c) =>
      c.query("select complete_operation($1,$2,'{}'::jsonb) ok", [s.tenantId, k]).then((r) => r.rows[0].ok));
    const launchR1 = () => repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:' + k, refundOf: k }, null, ctxA);
    const launchR2 = () => repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:' + k + 'b', refundOf: k }, null, ctxB);
    const jobs = i % 2 ? [launchComp, launchR1, launchR2] : [launchR1, launchR2, launchComp];
    const settled = await Promise.allSettled(jobs.map((f) => f()));
    const rejected = settled.filter((r) => r.status === 'rejected').length;
    assert.equal(rejected, 0, 'لا استثناء غير متوقع في السباق');
    const compRes = settled[i % 2 ? 0 : 2]; // موضع الإكمال حسب ترتيب الإطلاق
    if (compRes.status === 'fulfilled' && compRes.value === true) compTrue++;
    const st = await opStatus(k);
    const refunds = (await pools.adminPool.query("select count(*)::int n from ledger_entries where idempotency_key like $1", ['sys:refund:' + k + '%'])).rows[0].n;
    if (st === 'completed' && refunds > 0) both++;
    if (refunds > 1) dbl++;
    if (st === 'charged') stuck++;
  }
  assert.ok(compTrue >= 1, `فرع الإكمال الناجح مثبت (${compTrue}/${N})`);
  assert.equal(both, 0, 'لا عملية مكتملة ومستردة معًا');
  assert.equal(dbl, 0, 'لا استرداد مضاعف');
  assert.equal(stuck, 0, 'لا عملية عالقة بلا تسوية');
  // فرع فوز الاسترداد حتميًا (لا يُترك لصدفة السباق): استرداد أولًا ثم إكمال متأخر يخسر
  const k = 'r3race-late';
  const d = await repo.deduct(await sigU(s), s.tenantId, { actionKey: 'caption', idempotencyKey: k, payloadHash: 'h', operation: { kind: 'caption' } });
  assert.ok(!d.error);
  const rf = await repo.refund(s.tenantId, { idempotencyKey: 'sys:refund:' + k, refundOf: k }, null, await sigCtxOf(s));
  assert.equal(rf.refundedPoints, 0.2, 'الاسترداد فاز');
  const late = await withCtx(pools.appPool, signedCtx, (c) =>
    c.query("select complete_operation($1,$2,'{}'::jsonb) ok", [s.tenantId, k]).then((r) => r.rows[0].ok));
  assert.equal(late, false, 'الإكمال المتأخر يخسر بلا انقلاب حالة');
  assert.equal(await opStatus(k), 'failed_refunded', 'فرع الاسترداد مثبت حتميًا');
});

test('N2: كاسر تيار trial — الزراعة تتحول لمراجعة بشرية ولا تمنع تسجيلًا حقيقيًا (شكل r2probe)', async () => {
  // اضبط السقف على العدد الحالي: المنحة التالية لا تُسك لكن التسجيل ينجح
  const cur = await pools.adminPool.query("select count(*)::int c from credit_batches where kind='trial' and created_at > now() - interval '1 hour'");
  await pools.adminPool.query("update app_settings set value=$1 where key='trial_rate_cap'", [String(cur.rows[0].c)]);
  const r = await post('/api/signup', { email: 'capped@x.com', password: 'password123', businessName: 'متجر' });
  assert.equal(r.status, 201, 'كاسر التيار لا يمنع التسجيل الحقيقي — لا DoS');
  const acc = await r.json();
  const batches = await pools.adminPool.query("select count(*)::int c from credit_batches where tenant_id=$1", [acc.tenantId]);
  assert.equal(batches.rows[0].c, 0, 'لا دفعة تُسك فوق السقف');
  const queued = await pools.adminPool.query("select status, points::float8 p from topups where tenant_id=$1", [acc.tenantId]);
  assert.equal(queued.rows[0]?.status, 'pending_review', 'المنحة محالة لمراجعة المنصة');
  assert.equal(queued.rows[0]?.p, 20, 'بقيمة المنحة الثابتة');
  // شكل الزراعة من المسبار: حلقة auth تتجاوز السقف — لا استثناء، لكن لا رصيد يُسك
  let minted = 0;
  for (let i = 0; i < 5; i++) {
    await withCtx(pools.authPool, { userId: 'fu' + i, tenantId: 'ft' + i, isPlatform: true }, async (c) => {
      await c.query("insert into users (id, email, password_hash) values ($1, $2, 'x')", ['fu' + i, 'farm' + i + '@x.com']);
      await c.query('select complete_signup($1,$2,$3,$4,$5,$6)', ['fu' + i, 'ft' + i, 'مزرعة', ['inbox'], 'fb' + i, 'tk' + i]);
    });
    minted += (await pools.adminPool.query("select count(*)::int c from credit_batches where tenant_id=$1", ['ft' + i])).rows[0].c;
  }
  assert.equal(minted, 0, 'الزراعة فوق السقف لا تسك نقطة واحدة');
  // رفع السقف من قناة التشغيل يعيد المنح الفورية
  await pools.adminPool.query("update app_settings set value=$1 where key='trial_rate_cap'", [String(cur.rows[0].c + 10)]);
  const r2 = await post('/api/signup', { email: 'after-cap@x.com', password: 'password123', businessName: 'متجر' });
  assert.equal(r2.status, 201);
  const acc2 = await r2.json();
  assert.equal(await balance(acc2.tenantId), 20, 'بعد رفع السقف تُسك المنحة فوريًا');
  await pools.adminPool.query("update app_settings set value='60' where key='trial_rate_cap'");
});

test('N3: ترقية scrypt باللف — دخول سليم، لا دالة تعيين أعمى، والملح وحده يُكشف (شكل r2probe)', async () => {
  // حساب قديم بصيغة "ملح:هاش" ثم يُطبق عليه نفس لف الترحيل 026 بقناة المالك
  const { scryptSync } = await import('node:crypto');
  const salt = 'aabbccddeeff00112233445566778899';
  const legacyHash = salt + ':' + scryptSync('legacy-pass-1', salt, 32).toString('hex');
  await pools.adminPool.query("insert into users (id, email, name, password_hash) values ('usr_legacy', 'legacy@x.com', 'قديم', $1)", [legacyHash]);
  await pools.adminPool.query(`update users set legacy_salt = split_part(password_hash, ':', 1),
    password_hash = crypt(password_hash, gen_salt('bf')) where id = 'usr_legacy'`);
  const h0 = await pools.adminPool.query("select password_hash, legacy_salt from users where id='usr_legacy'");
  assert.ok(h0.rows[0].password_hash.startsWith('$2'), 'الهاش ملفوف bcrypt');
  assert.equal(h0.rows[0].legacy_salt, salt);
  // دوال 025 المستيلِدة لم تعد موجودة إطلاقًا (شكل المسبار: takeover)
  await assert.rejects(pools.authPool.query("select * from legacy_password_hash('legacy@x.com')"), /does not exist/);
  await assert.rejects(pools.authPool.query("select upgrade_legacy_password('usr_legacy','attacker-pw','atk-token')"), /does not exist/);
  // كشف الملح فقط — لا هاش، وللحسابات غير الملفوفة لا شيء
  const saltOut = await pools.authPool.query("select login_wrap_salt('legacy@x.com') as s");
  assert.equal(saltOut.rows[0].s, salt, 'الملح وحده يُكشف');
  const none = await pools.authPool.query("select login_wrap_salt('n3@x.com') as s");
  assert.equal(none.rows[0].s, null, 'حساب bcrypt صرف لا ملف له');
  // ولا جلسة سُكت للحساب القديم من أي استدعاء أعمى
  assert.equal((await pools.adminPool.query("select count(*)::int c from sessions where user_id='usr_legacy'")).rows[0].c, 0);
  // دخول خاطئ يرفض، وصحيح ينجح عبر اللف — سك الجلسة خلف تحقق crypt داخل القاعدة
  assert.equal((await post('/api/login', { email: 'legacy@x.com', password: 'wrong-pass-1' })).status, 401);
  const login = await post('/api/login', { email: 'legacy@x.com', password: 'legacy-pass-1' });
  assert.equal(login.status, 200, 'الحساب الملفوف لا يتقطع');
  assert.equal((await get('/api/me', (await login.json()).token)).status, 200, 'الجلسة صالحة');
  // تغيير كلمة السر يكسر اللف ويخزن bcrypt صرفًا
  const login2 = await post('/api/login', { email: 'legacy@x.com', password: 'legacy-pass-1' });
  const tk = (await login2.json()).token;
  const ch = await post('/api/account/password', { currentPassword: 'legacy-pass-1', newPassword: 'fresh-pass-99' }, tk);
  assert.equal(ch.status, 200, 'تغيير كلمة السر للحساب الملفوف يعمل');
  const h2 = await pools.adminPool.query("select legacy_salt from users where id='usr_legacy'");
  assert.equal(h2.rows[0].legacy_salt, null, 'راية اللف أزيلت — ترقية كاملة');
  assert.equal((await post('/api/login', { email: 'legacy@x.com', password: 'fresh-pass-99' })).status, 200);
});

// الجولة الرابعة: عزل سلطة المستأجر بتوقيع HMAC لا يملك دور التطبيق تزويره (migration 027).
// يعيد إنتاج أشكال r3probe الأربعة حرفيًا عبر نفس مسارات الكود — كلها يجب أن تُصد.
test('الجولة الرابعة R1-R4: دور تطبيق مخترق بلا توقيع لا يقرأ ولا يكتب عبر المستأجرين (r3probe)', async () => {
  const A = await signup('r4-atk@x.com');
  const V = await signup('r4-vic@x.com');
  await pools.adminPool.query("insert into products(id,tenant_id,title,price,stock) values('r4pv1',$1,'victim-secret',100,3) on conflict do nothing", [V.tenantId]);
  const dv = await repo.deduct(await sigU(V), V.tenantId, { actionKey: 'caption', idempotencyKey: 'r4-victim-op', payloadHash: 'h', operation: { kind: 'caption' } });
  assert.ok(!dv.error, 'تهيئة عملية مشحونة للضحية عبر مساره الشرعي');
  const balBefore = await balance(V.tenantId);

  // A) قراءة عبر tenant GUC مزوّر: كل الجداول المستأجرة فارغة
  { const c = await pools.appPool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.tenant_id',$1,true), set_config('app.user_id',$2,true)", [V.tenantId, A.userId]);
      assert.deepEqual((await c.query('select title from products')).rows, [], 'منتجات الضحية مخفية');
      for (const tb of ['orders', 'ledger_entries', 'credit_batches', 'operations', 'topups', 'idempotency_keys'])
        assert.equal((await c.query('select count(*)::int n from ' + tb)).rows[0].n, 0, tb + ' مخفي');
      await c.query('rollback');
    } finally { c.release(); } }

  // B) is_platform=on المزوّر لم يعد سلطة: لا قراءة كل الأنشطة ولا عضوية مالك مزورة ولا تحديث نشاط
  { const c = await pools.appPool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.is_platform','on',true)");
      assert.equal((await c.query('select count(*)::int n from tenants')).rows[0].n, 0, 'tenants مخفية');
      assert.equal((await c.query('select count(*)::int n from memberships')).rows[0].n, 0, 'memberships مخفية');
      await assert.rejects(
        c.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'owner',$3)", [V.tenantId, A.userId, ['inbox']]),
        /row-level security/, 'لا عضوية مالك مزورة');
      await c.query('rollback');
    } finally { c.release(); } }

  // C) إبطال عملية الضحية عبر refund_operation من سياق مزوّر: مرفوض (R2)
  { const c = await pools.appPool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.tenant_id',$1,true)", [V.tenantId]);
      await assert.rejects(
        c.query("select refund_operation($1,'r4-victim-op','r4xb','sys:refund:r4xl','attacker')", [V.tenantId]),
        /not signed/, 'refund_operation يرفض بلا توقيع');
      await c.query('rollback');
    } finally { c.release(); } }
  assert.equal(await opStatus('r4-victim-op'), 'charged', 'عملية الضحية لم تُبطل');

  // D) صرف رصيد الضحية عبر spend_credit من سياق مزوّر: مرفوض (R3)
  const vb = (await pools.adminPool.query('select id from credit_batches where tenant_id=$1 limit 1', [V.tenantId])).rows[0].id;
  { const c = await pools.appPool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.tenant_id',$1,true)", [V.tenantId]);
      await assert.rejects(c.query("select spend_credit($1,$2,5,'x','r4steal')", [V.tenantId, vb]), /not signed/);
      await c.query('rollback');
    } finally { c.release(); } }
  assert.equal(await balance(V.tenantId), balBefore, 'رصيد الضحية ثابت');

  // E) سبام شحنات في مستأجر الضحية: مرفوض (R4 عبر المستأجرين)
  await assert.rejects(
    withCtx(pools.appPool, { tenantId: V.tenantId, userId: A.userId }, (c) => c.query("select request_topup($1,500,'spam','r4sp1')", [V.tenantId])),
    /not signed/, 'request_topup يرفض التوقيع الغائب');

  // F) توقيع مخمّن مرفوض: لا صفوف رغم tenant_id الصحيح
  { const forged = 'deadbeef'.repeat(8);
    const n = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: A.userId, tenantSig: forged }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(n, 0, 'التوقيع المخمّن لا يفتح النطاق'); }

  // G) الإصدار نفسه محكم: دور التطبيق لا يستدعيه، ولا توقيع لغير العضو، والتوقيع الحقيقي يعمل
  await assert.rejects(pools.appPool.query("select issue_tenant_context('x',$1)", [V.tenantId]), /42501|permission denied/);
  assert.equal(await repo.issueTenantContext(A.token, V.tenantId), null, 'لا توقيع لغير عضو');
  const sig = await repo.issueTenantContext(V.token, V.tenantId);
  assert.ok(sig && sig.length === 64, 'توقيع HMAC صالح لجلسة عضو حقيقية');
  const titles = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId, tenantSig: sig, sessionHash: tokenHash(V.token) }, async (c) =>
    (await c.query('select title from products')).rows.map((r) => r.title));
  assert.ok(titles.includes('victim-secret'), 'التوقيع الحقيقي يفتح نطاقه الشرعي');

  // H) سر التوقيع بلا قراءة لأي دور تشغيل
  await assert.rejects(pools.appPool.query('select value from db_secrets'), /42501|permission denied/);
  await assert.rejects(pools.platformPool.query('select value from db_secrets'), /42501|permission denied/);
  await assert.rejects(pools.authPool.query('select value from db_secrets'), /42501|permission denied/);
});

// الجولة الخامسة (r4probe): لا إعادة تشغيل للتوقيع بلا جلسة حية، والهوية من الجلسة لا من GUC.
test('الجولة الخامسة: التوقيع مربوط بجلسة حية ومستخدمها، وإلغاء الجلسة/العضوية يبطلانه فورًا (r4probe)', async () => {
  const A = await signup('r5-atk@x.com');
  const V = await signup('r5-vic@x.com');
  await pools.adminPool.query("insert into products(id,tenant_id,title,price,stock) values('r5pv',$1,'victim-secret',100,3) on conflict do nothing", [V.tenantId]);
  const sigV = await repo.issueTenantContext(V.token, V.tenantId);
  const sigA = await repo.issueTenantContext(A.token, A.tenantId);

  // 1) توقيع مسرّب بلا جلسة (لا app.session_hash): لا صفوف حتى مع user_id الضحية
  { const n = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId, tenantSig: sigV }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(n, 0, 'التوقيع وحده بلا جلسة حية لا يفتح النطاق'); }

  // 2) توقيع المهاجم لنشاطه + user_id مزوّر لمالك الضحية: لا قراءة عضويات ولا زرع عضوية
  { const rows = await withCtx(pools.appPool, { tenantId: A.tenantId, userId: V.userId, tenantSig: sigA, sessionHash: tokenHash(A.token) }, async (c) =>
      (await c.query('select tenant_id,user_id,role from memberships')).rows);
    assert.equal(rows.length, 0, 'user_id المزوّر لا يطابق جلسة المهاجم — لا قراءة');
    await assert.rejects(
      withCtx(pools.appPool, { tenantId: A.tenantId, userId: V.userId, tenantSig: sigA, sessionHash: tokenHash(A.token) }, (c) =>
        c.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'owner',array['inbox'])", [V.tenantId, A.userId])),
      /row-level security|not signed/, 'لا زرع عضوية في نشاط آخر'); }

  // 3) توقيع المهاجم الصحيح مع user_id جلسته الحقيقي + نشاط الضحية في GUC: التوقيع لا يطابق النطاق
  { const n = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: A.userId, tenantSig: sigA, sessionHash: tokenHash(A.token) }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(n, 0, 'توقيع نشاطي لا يفتح نشاط غيري'); }

  // 4) إلغاء الجلسة يبطل التوقيع فورًا رغم أنه كان صالحًا
  { const before = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId, tenantSig: sigV, sessionHash: tokenHash(V.token) }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(before, 1, 'التوقيع الحي يعمل');
    await pools.adminPool.query('update sessions set revoked_at=now() where user_id=$1', [V.userId]);
    const after = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId, tenantSig: sigV, sessionHash: tokenHash(V.token) }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(after, 0, 'إلغاء الجلسة أبطل التوقيع فورًا');
    assert.equal(await repo.issueTenantContext(V.token, V.tenantId), null, 'لا إصدار من جلسة ملغاة'); }

  // 5) إزالة العضوية تبطل التوقيع فورًا
  { const M = await signup('r5-mem@x.com');
    await pools.adminPool.query("insert into memberships(tenant_id,user_id,role,sections) values($1,$2,'member',array['inbox'])", [V.tenantId, M.userId]);
    const sigM = await repo.issueTenantContext(M.token, V.tenantId);
    assert.ok(sigM, 'العضو يصدر توقيعًا');
    await pools.adminPool.query('delete from memberships where tenant_id=$1 and user_id=$2', [V.tenantId, M.userId]);
    const n = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: M.userId, tenantSig: sigM, sessionHash: tokenHash(M.token) }, async (c) =>
      (await c.query('select count(*)::int n from products')).rows[0].n);
    assert.equal(n, 0, 'إزالة العضوية أبطلت التوقيع فورًا'); }

  // 6) قراءة الهوية (tenants/memberships) بـ user_id مزوّر بلا جلسة: فارغة
  { const c = await pools.appPool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.user_id',$1,true)", [V.userId]);
      assert.equal((await c.query('select count(*)::int n from tenants')).rows[0].n, 0, 'لا أنشطة بـ user_id مزوّر');
      assert.equal((await c.query('select count(*)::int n from memberships')).rows[0].n, 0, 'لا عضويات بـ user_id مزوّر');
      await c.query('rollback');
    } finally { c.release(); } }
});

// الجولة السادسة (بقية مراجعة الجولة الخامسة): أوراكل العضوية مغلق —
// is_tenant_member/is_tenant_owner لا تجيبان إلا عن مستخدم الجلسة نفسه.
test('أوراكل العضوية: لا إجابة عن user_id غير مستخدم الجلسة، والاستعلام الشرعي يعمل', async () => {
  const A = await signup('oracle-a@x.com');
  const V = await signup('oracle-v@x.com');
  const ctxA = { tenantId: A.tenantId, userId: A.userId, tenantSig: await sigOf(A), sessionHash: tokenHash(A.token) };

  // المهاجم يسأل عن عضوية الضحية في نشاط الضحية — معلومة كانت تُكشف قبل الإغلاق
  const probe = await withCtx(pools.appPool, ctxA, async (c) => ({
    victimMembership: (await c.query('select is_tenant_member($1,$2) b', [V.tenantId, V.userId])).rows[0].b,
    victimOwnership: (await c.query('select is_tenant_owner($1,$2) b', [V.tenantId, V.userId])).rows[0].b,
    ownForeign: (await c.query('select is_tenant_member($1,$2) b', [V.tenantId, A.userId])).rows[0].b,
  }));
  assert.equal(probe.victimMembership, false, 'عضوية مستخدم آخر لا تُكشف رغم أنها موجودة فعلًا');
  assert.equal(probe.victimOwnership, false, 'ملكية مستخدم آخر لا تُكشف');
  assert.equal(probe.ownForeign, false, 'السؤال عن نفسك في نشاط غريب يبقى false');

  // ثغرة 031 التي كشفها المراجع: تزوير app.user_id أولًا ثم السؤال عن الزوج نفسه.
  // 032 تشترط جلسة حية مطابقة — بلا جلسة أو بجلسة غير مطابقة يعود false
  const noSession = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId }, async (c) =>
    (await c.query('select is_tenant_member($1,$2) b', [V.tenantId, V.userId])).rows[0].b);
  assert.equal(noSession, false, 'GUC مزوّر بلا جلسة حية لا يُجاب');
  const wrongSession = await withCtx(pools.appPool, { tenantId: V.tenantId, userId: V.userId, sessionHash: tokenHash(A.token) }, async (c) =>
    (await c.query('select is_tenant_member($1,$2) b', [V.tenantId, V.userId])).rows[0].b);
  assert.equal(wrongSession, false, 'جلسة شخص آخر لا تصادق على هوية مزوّرة');

  // ضابط إيجابي: الاستعلام الشرعي عن نفسك في نشاطك يعمل (السياسات تعتمد عليه)
  const pos = await withCtx(pools.appPool, ctxA, async (c) => ({
    member: (await c.query('select is_tenant_member($1,$2) b', [A.tenantId, A.userId])).rows[0].b,
    owner: (await c.query('select is_tenant_owner($1,$2) b', [A.tenantId, A.userId])).rows[0].b,
  }));
  assert.equal(pos.member, true, 'عضويتك في نشاطك تُجاب');
  assert.equal(pos.owner, true, 'ملكيتك لنشاطك تُجاب');

  // ضابط إيجابي عبر HTTP: السياسات لم تنكسر — قراءة النشاط الشرعية تمر
  const products = await (await get(`/api/tenants/${A.tenantId}/products`, A.token)).json();
  assert.ok(Array.isArray(products.products), 'قراءة المنتجات الشرعية عبر السياسات تعمل');
});
