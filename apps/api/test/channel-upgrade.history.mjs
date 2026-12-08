import{fixtureDatabaseDir}from'./fixture-database.mjs';
// ترقية قاعدة قائمة عليها بيانات: كود قديم (036) يبذر بيانات حقيقية، ثم migrate()
// يطبق 037+038، ثم الكود الحالي يخدم القاعدة المرقّاة — محاكاة نشر الإنتاج الفعلية:
// لا بيانات تُفقد، وسياق القناة يعمل، وسياسات الترقية تنطبق فورًا.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { execSync } from 'node:child_process';
import { rm, copyFile, mkdir, symlink, readdir, readFile, writeFile, access } from 'node:fs/promises';

const fixtureTag=randomBytes(6).toString('hex');
const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));process.env.PG_PORT=String(reserve.address().port);await new Promise(r=>reserve.close(r));
process.env.PG_DATA_DIR=fixtureDatabaseDir()+fixtureTag;
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const SRC = new URL('../', import.meta.url).pathname; // apps/api الحالي
const ROOT = SRC + '../../';
const COPY = '/tmp/onenest-channel-copy-'+fixtureTag;
let pools, adminMigrate, serverOld, serverNew, baseNew;

const call = (base, path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (base, path, body, token, headers = {}) => call(base, path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
const get = (base, path, token) => call(base, path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

before(async () => {
  // لقطة كود الجولة 12 (آخر قاعدة 036) من تاريخ git — تمثل الإنتاج قبل الترقية
  await mkdir(COPY, { recursive: true });
  execSync(`git -C ${ROOT} archive 2f775bf apps/api | tar -x -C ${COPY}`);
  await symlink(ROOT + 'node_modules', COPY + '/apps/api/node_modules');
  // New disposable fixture database, not a conversion of historical data.
  // Preserve archived migrations/behavior; only its obsolete DB-creation default changes.
  const oldDbPath=COPY+'/apps/api/src/db.mjs';
  const oldDb=await readFile(oldDbPath,'utf8');
  assert.ok(oldDb.includes('create database ${database}`'));
  await writeFile(oldDbPath,oldDb.replace('create database ${database}`',"create database ${database} encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'`"));
  const db = await import(COPY + '/apps/api/src/db.mjs');
  const { Repo } = await import(COPY + '/apps/api/src/repo.mjs');
  const { createApp } = await import(COPY + '/apps/api/src/server.mjs');
  adminMigrate = db.migrate;
  pools = await db.bootDb({ fresh: true, owner: true });
  assert.equal((await pools.adminPool.query('show server_encoding')).rows[0].server_encoding,'UTF8'); // يطبق 001..036 فقط
  const names = (await pools.adminPool.query('select name from _migrations order by name')).rows.map((r) => r.name);
  assert.ok(names.includes('036_tenant_channels.sql') && !names.some((n) => n >= '037'), 'القاعدة عند 036 قبل الاختبار');
  serverOld = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => serverOld.listen(0, r));
  const baseOld = `http://127.0.0.1:${serverOld.address().port}`;

  // بذر بيانات بالكود القديم عبر مساره الحقيقي: قناة ومحادثة ورسالة
  const s = await (await post(baseOld, '/api/signup', { email: 'upg@x.com', password: 'password123', businessName: 'قديم' })).json();
  const made = await (await post(baseOld, `/api/tenants/${s.tenantId}/channels`, { name: 'ويبهوك' }, s.token)).json();
  const inb = await post(baseOld, `/api/channels/${made.channel.id}/inbound`, { customerName: 'عميل قديم', body: 'رسالة ما قبل الترقية', eventId: 'pre-1' }, null, { 'x-channel-key': made.secret });
  assert.equal(inb.status, 201, 'رسالة مسجلة قبل الترقية');
  // أوردر ببيانات ما قبل 041 (بلا عنوان ولا حقول دفع) يُبذر بالكود القديم نفسه
  const prod = await (await post(baseOld, `/api/tenants/${s.tenantId}/products`, { title: 'قديم', price: 100, stock: 5 }, s.token)).json();
  const preOrder = await (await post(baseOld, `/api/tenants/${s.tenantId}/orders`, { productId: prod.product.id, qty: 1, customerName: 'عميل قديم', phone: '01012345678', governorate: 'القاهرة' }, s.token)).json();
  assert.equal(preOrder.order.status, 'summary', 'أوردر ما قبل الترقية مُبذر');
  // بذر دفعات كريدت بقاعدة 036: منتهية وبها باقٍ (تُحيى بـ053)، ومنتهية مستهلكة (تبقى صفرًا)
  await pools.adminPool.query(
    `insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source) values
     ('upg-expired', $1, 100, 100, 'topup', now() - interval '1 day', 'upg:expired'),
     ('upg-spent', $1, 50, 0, 'topup', now() - interval '1 day', 'upg:spent')`, [s.tenantId]);
  const trialRemaining = (await pools.adminPool.query(
    `select coalesce(sum(remaining),0)::float as r from credit_batches where tenant_id=$1 and kind='trial'`, [s.tenantId])).rows[0].r;
  globalThis.__upg = { s, made, preOrder, prod, trialRemaining };
  serverOld.closeAllConnections?.(); serverOld.close(); serverOld = null;

  // الترقية: الملفان الجديدان ثم migrate عبر المسار الحقيقي (كما في الإنتاج)
  for (const f of ['037_channel_least_privilege.sql', '038_channel_scoped_insert.sql', '039_channel_order_intake.sql', '040_channel_order_cap_serialized.sql', '041_order_full_details.sql', '042_payment_methods_lifecycle.sql', '043_payment_instructions_and_customer_confirm.sql', '044_order_draft_idempotency.sql', '045_customer_confirm_binding.sql', '046_session_bound_payment_instructions.sql', '047_terms_fingerprint.sql', '048_meta_whatsapp_webhook.sql', '049_auto_confirm_policy.sql', '050_auto_confirm_cap_serialized.sql', '051_shopper_terms_fingerprint.sql', '052_shopper_sender_binding.sql', '053_credits_no_expiry.sql', '054_tenant_prompts.sql', '055_prompt_layers.sql', '056_sales_quotes.sql', '057_platform_prompt_key_scope.sql', '058_sales_quote_lifecycle.sql', '059_quote_promotion_link.sql', '060_merchant_onboarding.sql', '061_mock_publish_scheduler.sql', '062_outbound_ledger.sql', '063_outbound_boundary_repair.sql', '064_local_cost_reservations.sql', '065_cost_overflow_hold.sql', '066_legacy_overflow_review.sql', '067_quote_title_snapshot.sql', '068_local_sales_coordinator.sql', '069_sales_operation_status.sql', '070_receipt_reconciliation.sql', '071_hold_reconciliation.sql', '072_raw_receipt_capture.sql', '073_review_boundary_fixes.sql', '074_dispatch_gate.sql', '075_connector_credentials.sql', '076_post_comments.sql', '077_comment_automation.sql', '078_service_booking.sql'])
    await copyFile(SRC + 'migrations/' + f, COPY + '/apps/api/migrations/' + f);
  // خادم بالكود الحالي على القاعدة المرقّاة
  const { Repo: RepoNew } = await import('../src/repo.mjs');
  const { createApp: createAppNew } = await import('../src/server.mjs');
  serverNew = createAppNew(new RepoNew(pools), { rateLimitMax: 1000 });
});

after(async () => {
  serverOld?.closeAllConnections?.(); serverOld?.close();
  serverNew?.closeAllConnections?.(); serverNew?.close();
  await pools?.stop();await rm(COPY,{recursive:true,force:true});
  let live=false;try{await access(process.env.PG_DATA_DIR+'/postmaster.pid');live=true;}catch{}if(!live)await rm(process.env.PG_DATA_DIR,{recursive:true,force:true});
});

test('ترقية 036→037+038 على بيانات حية: البيانات تصمد والسياسات الجديدة تنطبق', async () => {
  const { s, made, preOrder, prod, trialRemaining } = globalThis.__upg;
  delete globalThis.__upg;
  const applied = await adminMigrate(pools.adminPool);
  assert.deepEqual(applied, ['037_channel_least_privilege.sql', '038_channel_scoped_insert.sql', '039_channel_order_intake.sql', '040_channel_order_cap_serialized.sql', '041_order_full_details.sql', '042_payment_methods_lifecycle.sql', '043_payment_instructions_and_customer_confirm.sql', '044_order_draft_idempotency.sql', '045_customer_confirm_binding.sql', '046_session_bound_payment_instructions.sql', '047_terms_fingerprint.sql', '048_meta_whatsapp_webhook.sql', '049_auto_confirm_policy.sql', '050_auto_confirm_cap_serialized.sql', '051_shopper_terms_fingerprint.sql', '052_shopper_sender_binding.sql', '053_credits_no_expiry.sql', '054_tenant_prompts.sql', '055_prompt_layers.sql', '056_sales_quotes.sql', '057_platform_prompt_key_scope.sql', '058_sales_quote_lifecycle.sql', '059_quote_promotion_link.sql', '060_merchant_onboarding.sql', '061_mock_publish_scheduler.sql', '062_outbound_ledger.sql', '063_outbound_boundary_repair.sql', '064_local_cost_reservations.sql', '065_cost_overflow_hold.sql', '066_legacy_overflow_review.sql', '067_quote_title_snapshot.sql', '068_local_sales_coordinator.sql', '069_sales_operation_status.sql', '070_receipt_reconciliation.sql', '071_hold_reconciliation.sql', '072_raw_receipt_capture.sql', '073_review_boundary_fixes.sql', '074_dispatch_gate.sql', '075_connector_credentials.sql', '076_post_comments.sql', '077_comment_automation.sql', '078_service_booking.sql']);
  // Preserve the historical036->078 applied-list assertion above. Current
  // runtime requires the remaining schema too, not a silently frozen078 fixture.
  const historicalFingerprint=(await pools.adminPool.query('select terms_fingerprint from orders where id=$1',[preOrder.order.id])).rows[0].terms_fingerprint;
  const {migrate:migrateCurrent}=await import('../src/db.mjs');
  const remaining=(await readdir(SRC+'migrations')).filter(f=>f.endsWith('.sql')&&f>'078_service_booking.sql').sort();
  assert.deepEqual(await migrateCurrent(pools.adminPool),remaining);
  const legacyIdentity=(await pools.adminPool.query('select product_title_snapshot title,product_identity_revision revision,terms_fingerprint fingerprint from orders where id=$1',[preOrder.order.id])).rows[0];
  assert.deepEqual(legacyIdentity,{title:null,revision:'0',fingerprint:historicalFingerprint},'current upgrade keeps unknown legacy title and existing consent fingerprint');
  await new Promise((r) => serverNew.listen(0, r));
  baseNew = `http://127.0.0.1:${serverNew.address().port}`;

  // 053 — أثر الإحياء المقصود: الدفعة المنتهية ذات الباقي تُحسب، والمستهلكة تبقى صفرًا
  const balUpg = await (await get(baseNew, `/api/tenants/${s.tenantId}/credits/balance`, s.token)).json();
  assert.equal(balUpg.balance, trialRemaining + 100, 'الرصيد بعد الترقية = التجربة + الدفعة المحياة، والمستهلكة لا تضيف شيئًا');
  const batches053 = (await pools.adminPool.query(`select id, expires_at, remaining::float as rem from credit_batches where tenant_id=$1 and id like 'upg-%' order by id`, [s.tenantId])).rows;
  assert.ok(batches053.length === 2 && batches053.every((r) => r.expires_at === null), '053 يحيل كل الدفعات إلى بلا انتهاء');
  assert.equal(batches053.find((r) => r.id === 'upg-spent').rem, 0, 'المستهلَك يبقى صفرًا — لا نقاط تُستحدث');

  // البيانات القديمة تصمد وتُقرأ بالكود الجديد
  const convs = await (await get(baseNew, `/api/tenants/${s.tenantId}/inbox/conversations`, s.token)).json();
  assert.equal(convs.conversations.length, 1);
  assert.equal(convs.conversations[0].lastMessage, 'رسالة ما قبل الترقية');

  // سياق القناة يظل يُصدر ويعمل بعد الترقية — محادثة جديدة تُنسب للقناة صحيحًا
  const inb2 = await post(baseNew, `/api/channels/${made.channel.id}/inbound`, { customerName: 'عميل جديد', body: 'بعد الترقية', eventId: 'post-1' }, null, { 'x-channel-key': made.secret });
  assert.equal(inb2.status, 201, 'حقن ما بعد الترقية يعمل');

  // سياسة 038 تنطبق فورًا على قاعدة مرقّاة: لا نسبة لقناة أخرى بسياق مُسرب، ولا حذف (037)
  const raw = (await pools.authPool.query('select issue_channel_context($1,$2) as ctx', [made.channel.id, made.secret])).rows[0].ctx;
  const sep = raw.indexOf(':');
  const setCtx = "select set_config('app.user_id','',true), set_config('app.tenant_id',$1,true), set_config('app.is_platform','off',true), set_config('app.tenant_sig',$2,true), set_config('app.session_hash','',true), set_config('app.channel_id',$3,true)";
  const cc = await pools.appPool.connect();
  try {
    await cc.query('begin');
    await cc.query(setCtx, [s.tenantId, raw.slice(sep + 1), made.channel.id]);
    const del = await cc.query('delete from inbox_messages');
    assert.equal(del.rowCount, 0, '037: لا حذف بعد الترقية');
    await assert.rejects(
      cc.query("insert into conversations(id,tenant_id,channel,customer_name,channel_id) values('ux1',$1,'webhook','x','chn_other')", [s.tenantId]),
      /row-level security|policy/i, 'محادثة بمعرّف قناة مغاير مرفوضة بعد الترقية');
    await cc.query('rollback');
  } finally { cc.release(); }
  // ترقية 041+042 على أوردر قائم: لا بيانات تُفقد، والافتراضات تُملأ
  const preRow = (await pools.adminPool.query('select payment_method, payment_status, address_details from orders where id = $1', [preOrder.order.id])).rows[0];
  assert.deepEqual(preRow, { payment_method: 'cod', payment_status: 'unpaid', address_details: null }, 'أعمدة 041/042 بالافتراضيات على البيانات القائمة');
  // أوردر قديم بلا عنوان: التأكيد يُرفض حتى يُستكمل العنوان (قاعدة مراجعة 20 على بيانات مرقّاة)
  // بصمة 047 تُحسب للصفوف القائمة أثناء الترقية — تُقرأ من واجهة القائمة بعدها
  const preFp = (await (await get(baseNew, `/api/tenants/${s.tenantId}/orders`, s.token)).json()).orders.find((o) => o.id === preOrder.order.id).termsFingerprint;
  assert.ok(preFp, 'ترقية 047 تملأ بصمة الصفوف القائمة');
  const confBlocked = await post(baseNew, `/api/tenants/${s.tenantId}/orders/${preOrder.order.id}/confirm`, { expectedTotal: preOrder.order.total, termsFingerprint: preFp }, s.token);
  assert.equal(confBlocked.status, 409, 'أوردر مرقّى بلا عنوان لا يُأكَّد');
  const confOk = await post(baseNew, `/api/tenants/${s.tenantId}/orders/${preOrder.order.id}/confirm`, { expectedTotal: preOrder.order.total, termsFingerprint: preFp, addressDetails: 'عنوان مُستكمل بعد الترقية' }, s.token);
  assert.equal(confOk.status, 200, 'يُؤكَّد بعد استكمال العنوان');
  // مدخل أوردر القناة (039..042) يعمل على قاعدة مرقّاة: عنوان إلزامي وتحويل ينتظر التحقق
  const noAddr = await post(baseNew, `/api/channels/${made.channel.id}/inbound`, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'جديد', phone: '01012345678', governorate: 'القاهرة', eventId: 'post-ord-1' }, null, { 'x-channel-key': made.secret });
  assert.equal(noAddr.status, 400, 'أوردر قناة بلا عنوان مرفوض بعد الترقية');
  const ordNew = await (await post(baseNew, `/api/channels/${made.channel.id}/inbound`, { type: 'order', productId: prod.product.id, qty: 1, customerName: 'جديد', phone: '01012345678', governorate: 'القاهرة', addressDetails: 'عنوان', paymentMethod: 'instapay', eventId: 'post-ord-2' }, null, { 'x-channel-key': made.secret })).json();
  assert.equal(ordNew.order.paymentStatus, 'awaiting_verification', 'دورة الدفع تعمل بعد الترقية');
});
