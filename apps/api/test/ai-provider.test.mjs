import{fixtureDatabaseDir}from'./fixture-database.mjs';
// مزود openai-compatible الحقيقي: نجاح موسوم mock:false خلف الواجهة نفسها، حجب SSRF،
// عدم تسريب المفتاح في الأخطاء، واسترداد الخصم كاملًا عند فشل المزود أو غياب الإعداد.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.PG_PORT = '5460';
process.env.PG_DATA_DIR = fixtureDatabaseDir();
process.env.PLATFORM_ADMINS = 'op@wakeel.app';

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');

let pools, server, base, stub, stubPort, lastAuth;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'متجر' })).json());

const setProvider = (env) => {
  for (const k of ['AI_PROVIDER', 'AI_API_KEY', 'AI_MODEL', 'AI_BASE_URL', 'AI_ALLOW_LOCAL_PROVIDER']) delete process.env[k];
  Object.assign(process.env, env);
};

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { setProvider({}); server.closeAllConnections?.(); server.close(); await pools.stop(); stub?.close(); });

test('مزود مهيأ بمفتاح: كابشن حقيقي mock:false عبر الواجهة نفسها، والمفتاح يُرسل للمزود فقط', async () => {
  stub = http.createServer((req, res) => {
    lastAuth = req.headers.authorization;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'هودي شتوي بـ٣٥٠ جنيه — اطلبه دلوقتي' } }] }));
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  stubPort = stub.address().port;
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-test-secret-123', AI_MODEL: 'test-model', AI_BASE_URL: `http://127.0.0.1:${stubPort}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
  const s = await signup('ai1@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-1' }, s.token);
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.caption.mock, false, 'مخرجات حقيقية لا تُوسم mock');
  assert.equal(out.caption.provider, 'openai-compatible');
  assert.equal(out.caption.text, 'هودي شتوي بـ٣٥٠ جنيه — اطلبه دلوقتي');
  assert.equal(lastAuth, 'Bearer sk-test-secret-123', 'المفتاح ذهب للمزود');
  stub.close(); stub = null;
});

test('مزود غير مهيأ (بلا مفتاح): 502 صادق + استرداد كامل للخصم، بلا كابشن وهمي', async () => {
  setProvider({ AI_PROVIDER: 'openai-compatible' }); // بلا AI_API_KEY/AI_MODEL
  const s = await signup('ai2@x.com');
  const before20 = (await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-2' }, s.token));
  const out = await before20.json();
  assert.equal(before20.status, 502);
  assert.equal(out.refunded, true, 'الخصم استُرد');
  assert.match(out.error, /فشل مزود التوليد/);
  const bal = await (await call(`/api/tenants/${s.tenantId}/credits/balance`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.equal(bal.balance, 20, 'الرصيد المبدئي كاملًا');
});

test('حجب SSRF: عنوان شبكة خاصة بلا إذن صريح يرفض الإعداد ويسترد الخصم', async () => {
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-x', AI_MODEL: 'm', AI_BASE_URL: 'http://169.254.169.254/latest' });
  const s = await signup('ai3@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-3' }, s.token);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).refunded, true);
});

test('خطأ المزود لا يسرّب المفتاح ولا جسم الخطأ: حالة ورمز فقط + استرداد', async () => {
  stub = http.createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'wrong key sk-test-secret-999 leaked detail' } }));
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  stubPort = stub.address().port;
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-test-secret-999', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${stubPort}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
  const s = await signup('ai4@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-4' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 502);
  assert.equal(out.refunded, true);
  const body = JSON.stringify(out);
  assert.ok(!body.includes('sk-test-secret-999'), 'المفتاح لا يظهر في الرد');
  assert.ok(!body.includes('leaked detail'), 'جسم خطأ المزود لا يُعاد');
  stub.close(); stub = null;
});

test('الافتراضي يبقى mock موسومًا صراحة عند غياب أي إعداد', async () => {
  setProvider({});
  const s = await signup('ai5@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-5' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 200);
  assert.equal(out.caption.mock, true, 'mock موسوم دائمًا');
});

test('حجب نصي موسّع: نقطة ختامية/.localhost/.lan/اسم بلا نطاق/بيانات اعتماد مضمّنة (شكل مسبار r13)', async () => {
  const { OpenAICompatibleProvider } = await import('../src/providers/ai.mjs');
  const blocked = ['https://localhost./', 'https://foo.localhost/', 'https://printer.lan/', 'https://user:pw@evil.example/', 'https://printer/'];
  for (const u of blocked) {
    setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: u });
    assert.throws(() => new OpenAICompatibleProvider(), undefined, u);
  }
  for (const u of ['https://api.openai.com/v1']) {
    setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: u });
    new OpenAICompatibleProvider(); // لا رمية
  }
  // بيانات الاعتماد المضمّنة محجوبة حتى في وضع الاختبار المحلي
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: 'http://user:pw@127.0.0.1:9/v1', AI_ALLOW_LOCAL_PROVIDER: '1' });
  assert.throws(() => new OpenAICompatibleProvider(), /بيانات اعتماد/);
});

test('فحص العناوين المحلولة: أي عنوان خاص أو فراغ يرفض — الضمان ضد أسماء تُحل داخليًا', async () => {
  const { assertResolvedPublic } = await import('../src/providers/ai.mjs');
  assert.throws(() => assertResolvedPublic([]), /رفض|فشل/);
  assert.throws(() => assertResolvedPublic([{ address: '127.0.0.1', family: 4 }]));
  assert.throws(() => assertResolvedPublic([{ address: '100.64.0.1', family: 4 }]), 'CGNAT');
  assert.throws(() => assertResolvedPublic([{ address: '::ffff:127.0.0.1', family: 6 }]), 'v4-mapped');
  assert.throws(() => assertResolvedPublic([{ address: 'fd00::1', family: 6 }]));
  assert.throws(() => assertResolvedPublic([{ address: '8.8.8.8', family: 4 }, { address: '10.1.2.3', family: 4 }]), 'عنوان خاص واحد يكفي');
  assertResolvedPublic([{ address: '8.8.8.8', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]); // عامة: لا رمية
});

test('إعادة التوجيه لا تُتبع أبدًا: 307 لوجهة أخرى ⇒ فشل + استرداد، والهدف لا يُضرب (شكل مسبار r13)', async () => {
  let targetHit = false;
  const target = http.createServer((req, res) => { targetHit = true; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'REDIRECTED' } }] })); });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const red = http.createServer((req, res) => { res.writeHead(307, { location: `http://127.0.0.1:${target.address().port}/internal-admin` }); res.end(); });
  await new Promise((r) => red.listen(0, '127.0.0.1', r));
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'sk-redirect-secret', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${red.address().port}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
  const s = await signup('ai6@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'هودي', price: 350, idempotencyKey: 'ai-6' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 502);
  assert.equal(out.refunded, true, 'الخصم استُرد');
  assert.equal(targetHit, false, 'وجهة إعادة التوجيه لم تُضرب');
  const bal = await (await call(`/api/tenants/${s.tenantId}/credits/balance`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.equal(bal.balance, 20);
  target.close(); red.close();
});

test('رد المزود الضخم يُقطع تدفقًا بلا تجميع في الذاكرة: فشل + استرداد (شكل مسبار r13)', async () => {
  const big = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"choices":[{"message":{"content":"');
    const chunk = 'A'.repeat(1 << 20);
    let n = 0;
    const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write(chunk); if (++n >= 8) { clearInterval(t); res.end('"}}]}'); } }, 0);
    res.on('error', () => {});
  });
  await new Promise((r) => big.listen(0, '127.0.0.1', r));
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${big.address().port}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
  const s = await signup('ai7@x.com');
  const m0 = process.memoryUsage().rss;
  const t0 = Date.now();
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'x', price: 1, idempotencyKey: 'ai-7' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 502);
  assert.equal(out.refunded, true);
  assert.ok(Date.now() - t0 < 15000, 'قُطع مبكرًا لا عند النهاية');
  assert.ok((process.memoryUsage().rss - m0) / 1e6 < 100, 'لا تجميع ضخم في الذاكرة');
  big.close();
});

test('خطة أسبوعية تفشل منتصف التوليد (3 نجاحات ثم فشل): استرداد كامل ولا خطة جزئية', async () => {
  let calls = 0;
  stub = http.createServer((req, res) => {
    calls++;
    if (calls >= 4) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":{"code":"upstream"}}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'كابشن ' + calls } }] }));
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${stub.address().port}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
  const s = await signup('ai8@x.com');
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي', price: 500, stock: 10 }, s.token);
  await post(`/api/tenants/${s.tenantId}/products`, { title: 'كاب', price: 200, stock: 5 }, s.token);
  const r = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: (((d)=>(d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7)),d.toISOString().slice(0,10)))(new Date())), idempotencyKey: 'wk-partial' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 502);
  assert.equal(out.refunded, true, 'فشل اليوم الرابع يسترد خصم الخطة كاملًا');
  assert.ok(calls >= 4, 'التوليد وصل منتصف الأسبوع فعلًا');
  const bal = await (await call(`/api/tenants/${s.tenantId}/credits/balance`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.equal(bal.balance, 20, 'الرصيد كامل بعد الاسترداد');
  const plans = await (await call(`/api/tenants/${s.tenantId}/plans`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.equal(plans.plans.length, 0, 'لا خطة جزئية محفوظة');
  stub.close(); stub = null;
});

test('مصفوفة العناوين المحلولة الكاملة (شكل مسبار r15): كل نطاق خاص/انتقالي/توثيقي محجوب', async () => {
  const { assertResolvedPublic } = await import('../src/providers/ai.mjs');
  const blocked = ['127.0.0.1', '10.1.1.1', '169.254.169.254', '100.64.0.1', '192.0.0.1', '192.0.2.1',
    '198.51.100.1', '203.0.113.1', '192.88.99.1', '::1', 'fe80::1', 'fe81::1', 'febf::1', 'fec0::1',
    'fc00::1', '::ffff:7f00:1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '64:ff9b::a00:1', '2002:7f00:1::',
    '2001:db8::1', '::127.0.0.1'];
  for (const a of blocked) assert.throws(() => assertResolvedPublic([{ address: a }]), undefined, a);
  assertResolvedPublic([{ address: '93.184.216.34' }]);            // v4 عام
  assertResolvedPublic([{ address: '2001:4860:4860::8888' }]);     // v6 عام (Google DNS)
});

test('مهلة كلية قاسية: رد يقطر بايتات يتجاوز مهلة الخمول يُقطع ويُسترد (شكل مسبار r15)', async () => {
  process.env.AI_PROVIDER_DEADLINE_MS = '1500';
  try {
    const drip = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      let n = 0;
      const t = setInterval(() => { if (res.destroyed) { clearInterval(t); return; } res.write(' '); if (++n >= 7) { clearInterval(t); res.end('{"choices":[{"message":{"content":"late"}}]}'); } }, 400);
      res.on('error', () => {});
    });
    await new Promise((r) => drip.listen(0, '127.0.0.1', r));
    setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${drip.address().port}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
    const s = await signup('ai9@x.com');
    const t0 = Date.now();
    const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'x', price: 1, idempotencyKey: 'ai-9' }, s.token);
    const out = await r.json();
    assert.equal(r.status, 502);
    assert.equal(out.refunded, true, 'قطع المهلة يسترد الخصم');
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 4000, `قُطع عند المهلة الكلية لا عند النهاية (${elapsed}ms)`);
    drip.close();
  } finally { delete process.env.AI_PROVIDER_DEADLINE_MS; }
});

test('مصفوفة r16 الموسعة: 2000::/16 والصيغ الموسعة محجوبة، والعامة الشائعة مسموحة', async () => {
  const { assertResolvedPublic } = await import('../src/providers/ai.mjs');
  const blocked = ['0:0:0:0:0:ffff:7f00:1', '100::1', '5f00::1', '3fff::1', '2001:0db8::1', '2001:0000::1', '2001:0:1::1', '2001:10::1', '2000::1', '198.18.0.1', '255.255.255.255', '192.0.2.9'];
  for (const a of blocked) assert.throws(() => assertResolvedPublic([{ address: a }]), undefined, a);
  for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '2a00:1450::1']) assertResolvedPublic([{ address: a }]);
});

test('موازنة الخطة الإجمالية: مزود بطيء يفشل سريعًا باسترداد كامل بدل حجز الخصم طويلًا', async () => {
  process.env.AI_PLAN_BUDGET_MS = '3000';
  try {
    let calls = 0;
    const slow = http.createServer((req, res) => {
      calls++;
      setTimeout(() => { if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'كابشن' } }] })); } }, 1200);
      res.on('error', () => {});
    });
    await new Promise((r) => slow.listen(0, '127.0.0.1', r));
    setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: `http://127.0.0.1:${slow.address().port}/v1`, AI_ALLOW_LOCAL_PROVIDER: '1' });
    const s = await signup('ai10@x.com');
    await post(`/api/tenants/${s.tenantId}/products`, { title: 'هودي', price: 500, stock: 10 }, s.token);
    const t0 = Date.now();
    const r = await post(`/api/tenants/${s.tenantId}/plans`, { weekStart: (((d)=>(d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7)),d.toISOString().slice(0,10)))(new Date())), idempotencyKey: 'wk-budget' }, s.token);
    const elapsed = Date.now() - t0;
    const out = await r.json();
    assert.equal(r.status, 502);
    assert.equal(out.refunded, true, 'الخصم استُرد كاملًا');
    assert.ok(elapsed < 15000, `فشل عند حد الموازنة لا عند 7×20s (${elapsed}ms)`);
    const bal = await (await call(`/api/tenants/${s.tenantId}/credits/balance`, { headers: { authorization: `Bearer ${s.token}` } })).json();
    assert.equal(bal.balance, 20);
    slow.close();
  } finally { delete process.env.AI_PLAN_BUDGET_MS; }
});

test('فشل/بطء حلّ DNS يعامل كرفض: 502 + استرداد لا تعليق', async () => {
  setProvider({ AI_PROVIDER: 'openai-compatible', AI_API_KEY: 'k', AI_MODEL: 'm', AI_BASE_URL: 'https://no-such-host-zzqq.example.com/v1' });
  const s = await signup('ai11@x.com');
  const r = await post(`/api/tenants/${s.tenantId}/ai/caption`, { productTitle: 'x', price: 1, idempotencyKey: 'ai-11' }, s.token);
  const out = await r.json();
  assert.equal(r.status, 502);
  assert.equal(out.refunded, true);
  const bal = await (await call(`/api/tenants/${s.tenantId}/credits/balance`, { headers: { authorization: `Bearer ${s.token}` } })).json();
  assert.equal(bal.balance, 20);
});
