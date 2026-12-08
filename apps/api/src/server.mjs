import { fileURLToPath as __fu } from 'node:url';
import {webhookStatusRecorder} from './webhook-status-counters.mjs';
import{facebookCommentRehearsal,facebookCommentPostRef}from'./providers/facebook-comment-rehearsal.mjs';
import{createHmac}from'node:crypto';
import{instagramCommentRehearsal,instagramCommentPostRef}from'./providers/instagram-comment-rehearsal.mjs';
import {instagramTransportService} from './instagram-offline-transport.mjs';
import {instagramConnectorService} from './instagram-connector-service.mjs';
import {connectorAuthCoordinator} from './connector-auth.mjs';
import {ProviderIngressContextError} from './db.mjs';
import {healthResponse} from './health.mjs';
import {fixtureRequest} from './fixture-catalog.mjs';
// طبقة HTTP رفيعة فوق المستودع — التخويل هنا (401/403/404) والعزل الإضافي في RLS.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync, brotliCompressSync, constants as zc } from 'node:zlib';
import { createHash as _staticHash } from 'node:crypto';
import { extname, join } from 'node:path';
import { InsufficientBalance, tokenHash } from './repo.mjs';
import { SandboxError } from './shopper-sandbox.mjs';

// تحديد معدل بسيط في الذاكرة لمسارات المصادقة: 10 محاولات / 5 دقائق لكل IP.
// حدوده موثقة: يعمل لعملية واحدة فقط ويُفقد عند إعادة التشغيل — Redis عند الإنتاج.
const WINDOW_MS = 5 * 60 * 1000;

export function createApp(repo, { storeOrderLimit = 5, readiness=null, webhookCounters=null, connectorAuthConfigs = [], offlineInstagram = null, offlineCommentFixture = null, shopperSandbox = null, rateLimitMax = Number(process.env.RATE_LIMIT_MAX || 10),
  // الثقة في x-forwarded-for مطفأة افتراضيًا: الترويسة قابلة للتزوير خلف وكيل غير موثوق.
  // تُفعّل فقط عبر TRUST_PROXY=1 خلف وكيل عكسي مُدار يثبتها بنفسه.
  trustProxy = process.env.TRUST_PROXY === '1' } = {}) {
  const recordWebhookStatus=webhookStatusRecorder(webhookCounters);
  // Explicit server-owned disconnected callback rehearsal, absent by default.
  const connectorAuth = new Map(),connectorOrigins=new Map();
  for(const config of connectorAuthConfigs){
    if(connectorAuth.has(config.flow))throw Error('duplicate-auth-flow');
    connectorAuth.set(config.flow,connectorAuthCoordinator(repo,config));
    connectorOrigins.set(config.flow,new URL(config.redirectUri));
  }
  // Explicit local rehearsal only. Production returns404 before dependency construction.
  if(offlineInstagram&&process.env.NODE_ENV!=='production'){
    const {config,transport,...dependencies}=offlineInstagram;
    if(transport!==undefined&&(transport!==true||dependencies.exchange!==undefined||dependencies.profile!==undefined))throw Error('invalid-offline-transport-selection');
    if(connectorAuth.has('instagram-login'))throw Error('duplicate-auth-flow');
    const service=(transport===true?instagramTransportService:instagramConnectorService)({repo,config,...dependencies});
    const legacy=connectorAuthCoordinator(repo,config);
    connectorAuth.set('instagram-login',{...service,cleanup:(user,tenant)=>legacy.cleanup(user,tenant)});
    connectorOrigins.set('instagram-login',new URL(config.redirectUri));
  }
  // A server-owned synthetic fixture, not a raw provider callback. Disabled by default.
  let commentFixture=null;
  if(offlineCommentFixture&&process.env.NODE_ENV!=='production'){
    if(offlineCommentFixture.mode!=='offline-rehearsal')throw Error('invalid-comment-fixture-mode');
    commentFixture={accountId:'fixture-account',mediaId:'fixture-media',appSecret:'synthetic-not-provider-key'};
  }
  function connectorOriginMatches(req,flow){
    const expected=connectorOrigins.get(flow);
    if(!expected||typeof req.headers.host!=='string'||req.headers.host!==expected.host)return false;
    // Forwarded protocol is accepted only with the explicit sole-trusted-proxy setting.
    const protocol=req.socket.encrypted?'https':trustProxy&&req.headers['x-forwarded-proto']==='https'?'https':'http';
    if(protocol!==expected.protocol.slice(0,-1))return false;
    // Browser Origin is not present on navigations. If supplied it must match exactly.
    return !req.headers.origin||req.headers.origin===expected.origin;
  }
  const hits = new Map();
  const WINDOW_MS_LOCAL = WINDOW_MS;
  function pruneHits(now) {
    // تنظيف دوري: مفاتيح بلا نشاط داخل النافذة تُحذف — لا نمو بلا حد للذاكرة
    for (const [k, arr] of hits) if (!arr.length || now - arr[arr.length - 1] > WINDOW_MS_LOCAL) hits.delete(k);
  }
  let lastPrune = 0;
  function clientIp(req) {
    // خلف وكيل موثوق: آخر عنوان في x-forwarded-for هو الذي أضافه الوكيل نفسه — الباقي قابل للتزوير من العميل
    if (trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',').pop().trim();
    }
    return req.socket.remoteAddress || '?';
  }
  const storeHits = new Map();
  function storeLimited(req, kind, max, windowMs) {
    const key = kind + '|' + clientIp(req), now = Date.now();
    if (storeHits.size > 5000) for (const [k, v] of storeHits) if (!v.length || now - v[v.length - 1] > 600000) storeHits.delete(k);
    const arr = (storeHits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { storeHits.set(key, arr); return true; }
    arr.push(now); storeHits.set(key, arr); return false;
  }
  function rateLimited(req) {
    const path = new URL(req.url, 'http://x').pathname;
    if (!['/api/login', '/api/signup'].includes(path)) return false;
    const key = clientIp(req) + '|' + path;
    const now = Date.now();
    if (now - lastPrune > WINDOW_MS_LOCAL) { pruneHits(now); lastPrune = now; }
    const arr = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS_LOCAL);
    if (arr.length >= rateLimitMax) { hits.set(key, arr); return true; }
    arr.push(now); hits.set(key, arr);
    return false;
  }
  // سقوف مدخل الويبهوك — ثلاث طبقات منفصلة (مراجعة الجولة الثالثة عشرة):
  //  1) فيض IP قبل المصادقة: سقف سخي (300/دقيقة) يحدّ من كلفة فحص القاعدة تحت الهجوم،
  //     ولا يصله تشغيل سليم؛ مفاتيح العشوائية لا تُنشئ مدخلات قنوات في الذاكرة إطلاقًا.
  //  2) فشل المصادقة لكل IP (30/5د): محاولات المفتاح الخاطئ تُقفل وحدها —
  //     المفتاح الصحيح من نفس الـ IP (NAT/شبكة مشتركة) لا يتأثر بمحاولات غيره.
  //  3) حصة القناة بعد المصادقة (60/دقيقة): تُحسب للطلبات الناجحة فقط —
  //     مهاجم بلا مفتاح لا يستهلك حصة قناة لا يملكها.
  // حدوده موثقة: في الذاكرة لعملية واحدة — Redis موزع عند الإنتاج.
  const CHANNEL_WINDOW_MS = 60 * 1000;
  const HITS_MAX_KEYS = 5000; // سقف صلب لنمو الخريطة تحت فيض مفاتيح عشوائية
  function boundedSet(key, val) {
    if (!hits.has(key) && hits.size >= HITS_MAX_KEYS) hits.delete(hits.keys().next().value);
    hits.set(key, val);
  }
  function countHit(key, max, windowMs) {
    const now = Date.now();
    if (now - lastPrune > WINDOW_MS_LOCAL) { pruneHits(now); lastPrune = now; }
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) { boundedSet(key, arr); return true; }
    arr.push(now); boundedSet(key, arr);
    return false;
  }
  const webhookFloodLimited = (req) => countHit('ipf|' + clientIp(req), Number(process.env.CHANNEL_IP_RATE_MAX || 300), CHANNEL_WINDOW_MS);
  const webhookAuthFailLimited = (req) => countHit('chfail|' + clientIp(req), Number(process.env.CHANNEL_AUTH_FAIL_MAX || 30), WINDOW_MS_LOCAL);
  const channelQuotaLimited = (channelId) => countHit('chnq|' + channelId, Number(process.env.CHANNEL_RATE_MAX || 60), CHANNEL_WINDOW_MS);
  // ترويسات أمان على كل الردود (XSS/clickjacking) — مكملة لوسم CSP في الصفحات
  const staticCache = new Map();
  const mfaRequired = () => process.env.MFA_REQUIRED === '1' || (process.env.NODE_ENV === 'production' && process.env.MFA_REQUIRED !== '0');
  const SEC = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' };
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC }); res.end(JSON.stringify(body)); };
  const BODY_LIMIT = 100 * 1024; // 100KB سقفًا للجسم
  class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
  // Buffer bytes before decoding: a UTF-8 character can span HTTP chunks.
  // Per-chunk string coercion corrupts Arabic and changes signed webhook text.
  const readRawBody = async (req,limit=BODY_LIMIT) => {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'الطلب أكبر من الحد المسموح'); chunks.push(c); }
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)); }
    catch { throw new HttpError(400, 'ترميز UTF-8 غير صالح'); }
  };
  const readBody = async (req) => {
    const s = await readRawBody(req);
    try { return JSON.parse(s || '{}'); } catch { throw new HttpError(400, 'جسم JSON غير صالح'); }
  };
  const auth = (req) => repo.userByToken((req.headers.authorization || '').replace(/^Bearer /, ''));
  const fail = (res, out) => json(res, out.error, { error: out.message, ...(out.heldBy ? { heldBy: out.heldBy } : {}), ...(out.bad ? { bad: out.bad } : {}), ...(out.stale ? { stale: true } : {}), ...(out.stock !== undefined ? { stock: out.stock } : {}), ...(out.refunded !== undefined ? { refunded: out.refunded } : {}), ...(out.needsAddress ? { needsAddress: true } : {}), ...(out.unpaidTransfer ? { unpaidTransfer: true, paymentStatus: out.paymentStatus } : {}), ...(out.draftClosed ? { draftClosed: true } : {}), ...(out.code ? { code: out.code } : {}) });

  const server=http.createServer(async (req, res) => {
    try {
      if(await healthResponse(req,res,readiness,server))return;
      const url = new URL(req.url, 'http://x');
      const path = url.pathname;
      if(recordWebhookStatus){const family=path.match(/^\/webhooks\/(meta|store)\/[^/]+$/)?.[1];if(family)recordWebhookStatus(family,res);}
      let m;

      if(m=path.match(/^\/connect\/callback\/(facebook-business|instagram-login)$/)){
        if(process.env.NODE_ENV==='production'||!connectorAuth.has(m[1]))return json(res,404,{error:'غير موجود'});
        if(!connectorOriginMatches(req,m[1]))return json(res,400,{error:'callback-origin-mismatch'});
        if(req.method!=='GET')return json(res,405,{error:'GET مطلوب'});
        const page=await readFile(new URL('../../web/public/connector-callback.html',import.meta.url));
        res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store',...SEC,'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
        return res.end(page);
      }
      if (rateLimited(req)) return json(res, 429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
      if (path === '/api/signup' && req.method === 'POST') {
        const out = await repo.signup(await readBody(req) || {});
        return out.error ? fail(res, out) : json(res, 201, out);
      }
      if (path === '/api/login' && req.method === 'POST') {
        const body = await readBody(req) || {};
        // F6 (local mitigation): per-account failed-login throttle on top of the per-IP one.
        // In memory, single process only; a distributed attack needs Redis. Locks the account
        // for the window after N failures (a lockout can be abused to annoy a user; trade-off).
        const acctKey = typeof body.email === 'string' && body.email.length <= 320 ? 'acctfail|' + body.email.trim().toLowerCase() : null;
        const acctMax = Number(process.env.ACCOUNT_FAIL_MAX || 10), acctWin = Number(process.env.ACCOUNT_FAIL_WINDOW_MS || 15 * 60 * 1000);
        if (acctKey) {
          const nowT = Date.now();
          const fails = (hits.get(acctKey) || []).filter((t) => nowT - t < acctWin);
          if (fails.length >= acctMax) { hits.set(acctKey, fails); return json(res, 429, { error: 'محاولات كثيرة — جرّب بعد شوية' }); }
        }
        const out = await repo.login(body);
        if (out.error === 401 && acctKey) { const nowT = Date.now(); const arr = (hits.get(acctKey) || []).filter((t) => nowT - t < acctWin); arr.push(nowT); boundedSet(acctKey, arr); }
        else if (!out.error && acctKey) hits.delete(acctKey);
        return out.error ? fail(res, out) : json(res, 200, out);
      }

      if (path === '/api/logout' && req.method === 'POST') {
        await repo.logout((req.headers.authorization || '').replace(/^Bearer /, ''));
        return json(res, 200, { ok: true });
      }
      const user = await auth(req);
      // توقيع سياق المستأجر (migration 027): يُصدر لكل طلب بعد تحقق الجلسة والعضوية في القاعدة.
      // بلا توقيع صالح لا تقرأ RLS ولا دوال الرصيد بيانات المستأجر — لا ثقة بـ GUC مجردًا.
      if (user) {
        const rawToken = (req.headers.authorization || '').replace(/^Bearer /, '');
        user._sessionHash = tokenHash(rawToken);
        const tm = path.match(/^\/api\/tenants\/([^/]+)/);
        if (tm) {
          const sig = await repo.issueTenantContext(rawToken, tm[1]);
          if (sig) { user.tenantSig = sig; user.sigTenant = tm[1]; }
        }
      }
      // بوابة التوفير: حساب بكلمة مؤقتة لا يصل لغير /api/me و/api/logout و/api/account/password حتى يغيّرها
      if (user && user.must_change_password && !['/api/me', '/api/logout', '/api/account/password'].includes(path))
        return json(res, 403, { error: 'غيّر كلمة السر المؤقتة أولًا', mustChangePassword: true });
      if (user && user.is_platform_admin && !path.startsWith('/api/mfa/') && !['/api/me', '/api/logout'].includes(path)) {
        const st = await repo.mfaState(user);
        if (st.enabled && !st.verified) return json(res, 403, { error: 'أدخل كود التحقق بخطوتين', mfaRequired: true });
        if (!st.enabled && mfaRequired()) return json(res, 403, { error: 'فعّل التحقق بخطوتين أولًا', mfaEnrollRequired: true });
      }
      if (user && path.startsWith('/api/mfa/')) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST مطلوب' });
        if (path === '/api/mfa/status') { const out = await repo.mfaState(user); return json(res, 200, out); }
        if (countHit('mfa|' + user.id, 8, 5 * 60 * 1000)) return json(res, 429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
        if (path === '/api/mfa/enroll') { const out = await repo.mfaEnroll(user); return out.error ? fail(res, out) : json(res, 200, out); }
        if (path === '/api/mfa/confirm' || path === '/api/mfa/verify') { const b = await readBody(req) || {}; const out = await repo.mfaCheck(user, b.code, { confirm: path === '/api/mfa/confirm' }); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (path === '/api/account/erase' && req.method === 'POST') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (countHit('erase|' + user.id, 5, 15 * 60 * 1000)) return json(res, 429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
        const out = await repo.eraseAccount(user, await readBody(req) || {});
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (req.method === 'GET' && (m = path.match(/^\/api\/tenants\/([^/]+)\/export$/))) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (countHit('export|' + user.id, 5, 60 * 1000)) return json(res, 429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
        const out = await repo.exportAccount(user, m[1]);
        if (out.error) return fail(res, out);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="onenest-export.json"', ...SEC });
        return res.end(JSON.stringify(out));
      }
      if (path === '/api/account/password' && req.method === 'POST') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.changePassword(user, await readBody(req) || {});
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/connector-auth\/(facebook-business|instagram-login)\/(begin|complete|status|cleanup|cancel|recover|review)$/)){
        const coordinator=connectorAuth.get(m[2]);
        if(process.env.NODE_ENV==='production'||!coordinator||(['recover','review'].includes(m[3])&&typeof coordinator[m[3]]!=='function'))return json(res,404,{error:'غير موجود'});
        if(!connectorOriginMatches(req,m[2]))return json(res,400,{error:'callback-origin-mismatch'});
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const body=await readBody(req);
        if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(k=>k!==(m[3]==='recover'?'stateHash':['status','cancel','review'].includes(m[3])?'attemptId':'search'))||
          (['begin','cleanup'].includes(m[3])?Object.keys(body).length>0:m[3]==='recover'?typeof body.stateHash!=='string'||!/^[0-9a-f]{64}$/.test(body.stateHash):m[3]==='complete'?typeof body.search!=='string':!Number.isSafeInteger(body.attemptId)))return json(res,400,{error:'invalid-auth-request'});
        try{
          const out=await(m[3]==='review'?coordinator.review(user,m[1],body.attemptId):m[3]==='recover'?coordinator.recover(user,m[1],body.stateHash):m[3]==='cancel'?coordinator.cancel(user,m[1],body.attemptId):m[3]==='cleanup'?coordinator.cleanup(user,m[1]):m[3]==='begin'?coordinator.begin(user,m[1]):m[3]==='status'?coordinator.status(user,m[1],body.attemptId):coordinator.complete(user,m[1],body.search));
          return json(res,out.error?400:200,out);
        }catch(e){
          if(e?.code==='42501')return json(res,403,{error:'owner-session-required'});
          if(['invalid-auth-response'].includes(e?.message))return json(res,400,{error:'invalid-auth-response'});
          throw e;
        }
      }
      // Explicit opt-in for local simulation. Never enabled by the normal entrypoint.
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/sandbox\/shopper\/(catalog|catalog-read|quote|confirm|status|dispatch|retry|erase|cleanup)$/)) {
        if (!shopperSandbox || process.env.NODE_ENV === 'production') return json(res,404,{error:'غير موجود'});
        if (!user) return json(res,401,{error:'سجّل الدخول الأول'});
        if (req.method !== 'POST') return json(res,405,{error:'POST مطلوب'});
        const allowed = await repo.access(user,m[1],['catalog','catalog-read'].includes(m[2])?'products':'orders');
        if (allowed.error) return fail(res,allowed);
        if(['erase','cleanup'].includes(m[2]) && allowed.role!=='owner') return json(res,403,{error:'للمالك فقط'});
        try {
          return json(res,200,await shopperSandbox.handle(m[1],m[2],await readBody(req),{actorId:user.id,tenantSig:user.sigTenant===m[1]?user.tenantSig:null,sessionHash:user._sessionHash,userId:user.id}));
        } catch(e) {
          if (e instanceof SandboxError) return json(res,e.status,{error:e.message,code:e.code,sandbox:true});
          throw e;
        }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/fixture-catalog\/sources(?:\/(fs_[0-9a-f]{32})(?:\/(mappings|snapshots|reports)(?:\/([^/]+))?)?)?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let action=null;
        if(!m[2])action=req.method==='POST'?'create':req.method==='GET'?'list':null;
        else if(m[3]==='mappings'&&!m[4])action=req.method==='PUT'?'mappingPut':req.method==='GET'?'mappingGet':null;
        else if(m[3]==='snapshots')action=req.method==='POST'&&!m[4]?'snapshotPut':req.method==='GET'&&m[4]?'snapshotGet':null;
        else if(m[3]==='reports')action=req.method==='POST'&&!m[4]?'reportCreate':req.method==='GET'&&m[4]?'reportGet':null;
        if(!action)return json(res,405,{error:'طريقة غير متاحة'});
        let body={};if(['POST','PUT'].includes(req.method)){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>BODY_LIMIT)throw new HttpError(413,'الطلب أكبر من الحد المسموح');chunks.push(c);}try{const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));body=JSON.parse(raw);const check=v=>{if(typeof v==='string'&&(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/u.test(v)))throw Error();if(v&&typeof v==='object')for(const [k,x]of Object.entries(v)){check(k);check(x);}};check(body);}catch{throw new HttpError(400,'جسم JSON غير صالح');}}
        const out=await fixtureRequest(repo,user,m[1],action,{sourceId:m[2]||null,reportId:m[4],rev:m[4],body,cursor:url.searchParams.get('cursor')});
        return out.error?fail(res,out):json(res,(['create','reportCreate'].includes(action)||(action==='snapshotPut'&&!out.replay))?201:200,out);
      }
      if (path === '/api/me' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        return json(res, 200, { id: user.id, email: user.email, name: user.name, isPlatformAdmin: user.is_platform_admin, mustChangePassword: user.must_change_password, mfaRequired: !!user.is_platform_admin && mfaRequired() });
      }
      if (path === '/api/tenants' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        return json(res, 200, { tenants: await repo.myTenants(user) });
      }

      if (m = path.match(/^\/api\/tenants\/([^/]+)\/members$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') {
          const out = await repo.inviteMember(user, m[1], await readBody(req) || {});
          return out.error ? fail(res, out) : json(res, 201, out);
        }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/credits\/balance$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.balance(user, m[1]);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/credits\/topups$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') {
          const out = await repo.requestTopup(user, m[1], await readBody(req) || {});
          return out.error ? fail(res, out) : json(res, 201, out);
        }
        if (req.method === 'GET') {
          const out = await repo.myTopups(user, m[1],{cursor:url.searchParams.get('cursor')});
          return out.error ? fail(res, out) : json(res, 200, out);
        }
      }

      if (m = path.match(/^\/api\/tenants\/([^/]+)\/catalog-import\/(template|export|preview|commit)$/)) {
        if (!user) return json(res,401,{error:'سجّل الدخول الأول'});
        if (req.method !== (['template','export'].includes(m[2]) ? 'GET' : 'POST')) return json(res,405,{error:'طريقة غير مسموحة'});
        const out=await repo.catalogImport(user,m[1],m[2],['template','export'].includes(m[2]) ? {} : await readBody(req) || {});
        return out.error ? fail(res,out) : json(res,200,out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/products$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.addProduct(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        if (req.method === 'GET') { const out = await repo.listProducts(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/stock\/alerts$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.stockAlerts(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/stock\/alerts\/([^/]+)\/read$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.markStockAlertRead(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/products\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'PATCH' || req.method === 'POST' || req.method === 'PUT') { const out = await repo.updateProduct(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/customers$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') {
          const qs = new URL(req.url, 'http://x').searchParams;
          const out = await repo.listCustomers(user, m[1], { cursor: qs.get('cursor'), asOf: qs.get('asOf') });
          return out.error ? fail(res, out) : json(res, 200, out);
        }
        return json(res, 405, { error: 'GET مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/customers\/([^/]+)\/orders$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') {
          let phone;
          try { phone = decodeURIComponent(m[2]); } catch { return json(res, 400, { error: 'ترميز رابط غير صالح' }); }
          const out = await repo.listCustomerOrders(user, m[1], phone, { cursor: new URL(req.url, 'http://x').searchParams.get('cursor') });
          return out.error ? fail(res, out) : json(res, 200, out);
        }
        return json(res, 405, { error: 'GET مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.addOrder(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        if (req.method === 'GET') { const out = await repo.listOrders(user, m[1], {cursor:url.searchParams.get('cursor')}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/confirm$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.confirmOrder(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/cancel$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.cancelOrder(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/status$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const b = await readBody(req) || {}; const out = await repo.setOrderStatus(user, m[1], m[2], b.status, { reason: b.reason, restock: b.restock }); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/shipping$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST' || req.method === 'PATCH') { const out = await repo.setOrderShipping(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/ask$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.askAssistant(user, m[1], (await readBody(req) || {}).question); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/cod-report$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const d = new URL(req.url, 'http://x').searchParams.get('days'); const out = await repo.codReport(user, m[1], { days: d ? Number(d) : 30 }); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      // تفاصيل أوردر واحد (060): قراءة فقط — الموافقة والدفع والمصدر كما هي مخزنة
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/details$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method !== 'GET') return json(res, 405, { error: 'GET مطلوب' });
        const out = await repo.orderDetails(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out);
      }
      // تحقق المالك من دفع التحويلات اليدوية (042) — فعل صاحب الحساب فقط، لا مسار قناة له
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/payment$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.verifyOrderPayment(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/payment-methods$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method==='GET'||req.method==='PUT'){const out=await repo.merchantPaymentMethods(user,m[1],req.method==='PUT'?(await readBody(req)||{}):null);return out.error?fail(res,out):json(res,200,out);}
      }
      // بيانات استقبال التحويل (043): قراءة لأي عضو، كتابة وتدقيق للمالك فقط
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/payment-instructions$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getPaymentInstructions(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'PUT') { const out = await repo.setPaymentInstructions(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/payment-instructions\/audit$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getPaymentInstructionsAudit(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      // سياسة التأكيد التلقائي (049): قراءة لأي عضو، ضبط للمالك، والسجل للمالك
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/auto-confirm-policy$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getAutoConfirmPolicy(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'PUT') { const out = await repo.setAutoConfirmPolicy(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/auto-confirm-log$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getAutoConfirmLog(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/merchant-shipping$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','PUT'].includes(req.method))return json(res,405,{error:'GET أو PUT مطلوب'});
        const body=req.method==='PUT'?await readBody(req):null;if(req.method==='PUT'&&(!body||typeof body!=='object'||Array.isArray(body)))return json(res,400,{error:'بيانات شحن غير صالحة'});const out=await repo.merchantShipping(user,m[1],body);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/assistant-preview$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const out=await repo.previewSalesAssistant(user,m[1],await readBody(req));return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/budget-rules\/simulate$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const out=await repo.budgetRulesSimulate(user,m[1],await readBody(req)||{});return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/budget-rules(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const out=await repo.budgetRules(user,m[1],m[2]||null,req.method==='POST'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/automation-prefs$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const out=await repo.automationPrefs(user,m[1],req.method==='POST'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/campaign-templates(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const out=await repo.campaignTemplates(user,m[1],m[2]||null,req.method==='POST'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/campaign-preparations(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const out=await repo.campaignPreparations(user,m[1],m[2]||null,req.method==='POST'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/studio-briefs\/([^/]+)\/image$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const a=await repo.access(user,m[1],'ads');if(a.error)return fail(res,a);
        let body=null;if(req.method==='POST'){if(countHit('studioimage|'+user.id+'|'+m[1],6,60000)||countHit('studioimage-tenant|'+m[1],20,60000))return json(res,429,{error:'محاولات الصور كثيرة. انتظر دقيقة قبل المحاولة'});try{body=JSON.parse(await readRawBody(req,720000));}catch(e){if(e.status)throw e;return json(res,400,{error:'جسم JSON غير صالح'});}if(!body||Array.isArray(body)||typeof body!=='object')return json(res,400,{error:'بيانات صورة غير صالحة'});}
        const out=await repo.studioImage(user,m[1],m[2],body);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/studio-briefs\/([^/]+)\/campaign-seed$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const body=await readBody(req);if(!body||Object.keys(body).some(k=>k!=='version'))return json(res,400,{error:'نسخة الموجز فقط مطلوبة'});
        const out=await repo.studioCampaignSeed(user,m[1],m[2],body.version);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/studio-briefs(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET أو POST مطلوب'});
        const out=req.method==='GET'&&!m[2]?await repo.studioBriefs(user,m[1]):await repo.studioBrief(user,m[1],m[2]||null,req.method==='POST'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);
      }
      // قائمة محافظات الشحن المدعومة — منتقي الواجهة بدل النص الحر (مراجعة 21)
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/shipping-rates$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listShippingRates(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      // قنوات الويبهوك الواردة: مسار عمومي بتفويض المفتاح (لا جلسة مستخدم) + مسارات إدارة بقسم settings
      // ويبهوك واتساب الأعمال (048): عام بلا مفتاح قناة — المصادقة توقيع المنصة
      if (m = path.match(/^\/webhooks\/meta\/([^/]+)$/)) {
        if (webhookFloodLimited(req)) return json(res, 429, { error: 'محاولات كثيرة من هذا العنوان — جرّب بعد شوية' });
        if (req.method === 'GET') {
          const out = await repo.metaWebhookVerify(m[1], url.searchParams.get('hub.mode'), url.searchParams.get('hub.verify_token'), url.searchParams.get('hub.challenge'));
          if (out.error) return json(res, out.error, { error: out.message });
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end(out.challenge);
        }
        if (req.method === 'POST') {
          const raw = await readRawBody(req);
          const out = await repo.metaWebhookInbound(m[1], raw, req.headers['x-hub-signature-256']);
          return out.error ? fail(res, out) : json(res, 200, out);
        }
        return json(res, 405, { error: 'GET أو POST مطلوب' });
      }
      // ويبهوك متجر (098/P5): عام بلا مفتاح قناة — المصادقة HMAC بسرّ الاتصال
      // على الجسم الخام في الترويسة x-store-signature-256 (عقد التثبيت المحلي).
      if (m = path.match(/^\/webhooks\/store\/([^/]+)$/)) {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST مطلوب' });
        if (webhookFloodLimited(req)) return json(res, 429, { error: 'محاولات كثيرة من هذا العنوان — جرّب بعد شوية' });
        const raw = await readRawBody(req);
        const out = await repo.storeWebhookInbound(m[1], raw, req.headers['x-store-signature-256']);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (m = path.match(/^\/api\/channels\/([^/]+)\/inbound$/)) {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST مطلوب' });
        if (webhookFloodLimited(req)) return json(res, 429, { error: 'محاولات كثيرة من هذا العنوان — جرّب بعد شوية' });
        // المصادقة قبل الحصة: مصير الطلب يُبنى على صحة المفتاح لا على مجرد الوصول —
        // هكذا لا يحجب مهاجمٌ بمفاتيح خاطئة قناةً لا يملكها عن صاحبها.
        const ctx = await repo.channelKeyContext(m[1], req.headers['x-channel-key'] || '');
        if (!ctx) {
          if (webhookAuthFailLimited(req)) return json(res, 429, { error: 'محاولات مفاتيح خاطئة كثيرة من هذا العنوان — جرّب بعد شوية' });
          return json(res, 401, { error: 'مفتاح قناة غير صالح أو القناة موقوفة' });
        }
        if (channelQuotaLimited(m[1])) return json(res, 429, { error: 'محاولات كثيرة على هذه القناة — جرّب بعد شوية' });
        const out = await repo.channelInbound(m[1], await readBody(req) || {}, ctx);
        return out.error ? fail(res, out) : json(res, 201, out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/resolve-config-conflict$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.resolveChannelConfigConflict(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/store-config$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'PUT') { const out = await repo.setStoreConnectionConfig(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/store-events$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listStoreEvents(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/meta-config$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'PUT') { const out = await repo.setChannelMetaConfig(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/simulate-inbound$/)) {
        // باب محلي موسوم لقنوات المحاكاة فقط (بجلسة التاجر) — لا يقبل قناة حقيقية
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.simulateChannelInbound(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.createChannel(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        if (req.method === 'GET') { const out = await repo.listChannels(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/channels\/([^/]+)\/revoke$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.revokeChannel(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/simulate$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.simulateInbound(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listConversations(user, m[1], {cursor:url.searchParams.get('cursor')}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/quick-replies(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(!m[2]&&req.method==='GET')out=await repo.listQuickReplies(user,m[1]);
        else if(!m[2]&&req.method==='POST'){out=await repo.addQuickReply(user,m[1],await readBody(req)||{});return out.error?fail(res,out):json(res,201,out);}
        else if(m[2]&&req.method==='DELETE')out=await repo.deleteQuickReply(user,m[1],m[2]);
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/orders\/([^/]+)\/cod-check$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(req.method==='GET')out=await repo.getCodCheck(user,m[1],m[2]);
        else if(req.method==='POST')out=await repo.setCodCheck(user,m[1],m[2],await readBody(req)||{});
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if (m = path.match(/^\/api\/store\/([a-z0-9-]{3,30})(\/orders)?$/)) {
        const sc = { ...SEC, 'cache-control': 'no-store' };
        const pj = (st, o) => { res.writeHead(st, { 'content-type': 'application/json; charset=utf-8', ...sc }); return res.end(JSON.stringify(o)); };
        if (!m[2] && req.method === 'GET') {
          if (storeLimited(req, 'cat', 120, 60000)) return pj(429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
          const out = await repo.storeCatalogPublic(m[1]); return out.error ? pj(out.error, { error: out.message }) : pj(200, out);
        }
        if (m[2] && req.method === 'POST') {
          if (storeLimited(req, 'ord', storeOrderLimit, 600000)) return pj(429, { error: 'محاولات كثيرة — جرّب بعد شوية' });
          const out = await repo.storeOrderPublic(m[1], await readBody(req) || {}); return out.error ? pj(out.error, { error: out.message }) : pj(200, out);
        }
        return pj(405, { error: 'طريقة غير مدعومة' });
      }
      if (req.method === 'GET' && /^\/s\/[a-z0-9-]{3,30}$/.test(path)) {
        const page = await readFile(new URL('../../web/public/store.html', import.meta.url));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SEC, 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'" });
        return res.end(page);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/store(?:\/(blocked)(?:\/([^/]+))?)?$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        let out;
        if (!m[2] && req.method === 'GET') out = await repo.getStoreSettings(user, m[1]);
        else if (!m[2] && req.method === 'PUT') out = await repo.putStoreSettings(user, m[1], await readBody(req) || {});
        else if (m[2] && !m[3] && req.method === 'POST') out = await repo.addStoreBlocked(user, m[1], await readBody(req) || {});
        else if (m[2] && m[3] && req.method === 'DELETE') out = await repo.removeStoreBlocked(user, m[1], decodeURIComponent(m[3]));
        else return json(res, 405, { error: 'طريقة غير مدعومة' });
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/(tasks|segments)(?:\/([^/]+))?(?:\/(flag-upset))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(m[2]==='segments'){if(m[3]||req.method!=='GET')return json(res,405,{error:'طريقة غير مدعومة'});out=await repo.listSegments(user,m[1]);}
        else if(!m[3]&&req.method==='GET')out=await repo.listTasks(user,m[1],{status:new URL(req.url,'http://x').searchParams.get('status')||'open'});
        else if(!m[3]&&req.method==='POST'){out=await repo.createTask(user,m[1],await readBody(req)||{});return out.error?fail(res,out):json(res,201,out);}
        else if(m[3]&&m[4]==='flag-upset'&&req.method==='POST')out=await repo.flagUpsetConversation(user,m[1],m[3]);
        else if(m[3]&&!m[4]&&req.method==='PATCH')out=await repo.updateTask(user,m[1],m[3],await readBody(req)||{});
        else if(m[3]&&!m[4]&&req.method==='DELETE')out=await repo.deleteTask(user,m[1],m[3]);
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/inbox\/locks(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(!m[2]&&req.method==='GET')out=await repo.listConversationLocks(user,m[1]);
        else if(m[2]&&req.method==='PUT')out=await repo.lockConversation(user,m[1],m[2]);
        else if(m[2]&&req.method==='DELETE')out=await repo.lockConversation(user,m[1],m[2],{release:true});
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/inbox\/reads$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(req.method==='GET')out=await repo.listConversationReads(user,m[1]);
        else if(req.method==='PUT')out=await repo.markConversationRead(user,m[1],await readBody(req)||{});
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/nabih-lessons(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(!m[2]&&req.method==='GET')out=await repo.listNabihLessons(user,m[1]);
        else if(!m[2]&&req.method==='POST'){out=await repo.addNabihLesson(user,m[1],await readBody(req)||{});return out.error?fail(res,out):json(res,201,out);}
        else if(m[2]&&req.method==='DELETE')out=await repo.deleteNabihLesson(user,m[1],m[2]);
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/inbox\/assignees$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method!=='GET')return json(res,405,{error:'GET مطلوب'});
        const out=await repo.listAssignees(user,m[1]);return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/assign$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const out=await repo.assignConversation(user,m[1],m[2],await readBody(req)||{});return out.error?fail(res,out):json(res,200,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/(state|notes)$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});
        const out=m[3]==='state'?await repo.conversationState(user,m[1],m[2],await readBody(req)||{}):await repo.conversationNote(user,m[1],m[2],await readBody(req)||{});
        return out.error?fail(res,out):json(res,200,out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/messages$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listMessages(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/sales-assist$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.salesAssist(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/local-sales-status$/)) {
        if (!user) return json(res,401,{error:'سجّل الدخول الأول'});
        if (req.method !== 'GET') return json(res,405,{error:'GET مطلوب'});
        const out=await repo.localSalesStatus(user,m[1],m[2]);return out.error?fail(res,out):json(res,200,out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/booking-assist$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.bookingAssist(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/booking-offers$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listBookingOffers(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/sales-quotes\/([^/]+)\/prepare-local$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.prepareLocalSales(user, m[1], m[2], m[3], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/sales-quotes$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listSalesQuotes(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/ai-modules(?:\/([^/]+))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method==='GET'&&!m[2]){const out=await repo.aiModules(user,m[1]);return out.error?fail(res,out):json(res,200,out);}
        if(req.method==='PUT'&&m[2]){const out=await repo.aiModules(user,m[1],m[2],await readBody(req)||{});return out.error?fail(res,out):json(res,200,out);}
        return json(res,405,{error:'GET للقائمة أو PUT لقسم محدد'});
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/context-instructions\/([^/]+)$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(['GET','PUT'].includes(req.method)){const out=await repo.contextInstructions(user,m[1],m[2],req.method==='PUT'?(await readBody(req)||{}):null);return out.error?fail(res,out):json(res,200,out);}
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/prompts$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getPrompts(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'PUT') { const out = await repo.updatePrompts(user, m[1], await readBody(req)); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/onboarding$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getOnboarding(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'PUT') { const out = await repo.confirmOnboardingStep(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/onboarding\/dismiss$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.dismissOnboarding(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }

      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services\/([^/]+)\/calendar-sources$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.addExternalCalendarSource(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'GET') { const out = await repo.listExternalCalendarSources(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/calendar-sources\/([^/]+)\/import$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.importExternalCalendar(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/reconciliation$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listReconciliationItems(user, m[1], { status: (url.searchParams.get('status') || 'open') }); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/reconciliation\/([^/]+)\/resolve$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const b = await readBody(req) || {}; const out = await repo.resolveReconciliation(user, m[1], m[2], b.action, b); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/infer$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.runConversationInference(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/inference-runs$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listInferenceRuns(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/inbox\/conversations\/([^/]+)\/suggest$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.suggestReply(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/comments\/notification-rehearsal$/)){
        if(!commentFixture)return json(res,404,{error:'غير متاح'});
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        const permission=await repo.access(user,m[1],'comments');if(permission.error)return fail(res,permission);
        const {accountId,mediaId,appSecret}=commentFixture,postRef=instagramCommentPostRef(accountId,mediaId);
        if(req.method==='GET')return json(res,200,{state:'offline-comment-notification-rehearsal',accountId,mediaId,postRef,facebookPostRef:facebookCommentPostRef('fixture-page','fixture-post'),providerVerified:false,externalSend:false});
        if(req.method!=='POST')return json(res,405,{error:'طريقة غير مدعومة'});
        const body=await readBody(req);if(!body||Object.keys(body).some(k=>!['commentId','text','username','parentId','platform'].includes(k)))return json(res,400,{error:'بيانات تجربة غير صالحة'});
        if(body.platform!==undefined&&!['instagram','facebook'].includes(body.platform))return json(res,400,{error:'قناة تجربة غير صالحة'});
        if(body.platform==='facebook'){
          const rawBody=Buffer.from(JSON.stringify([{object:'page',entry:[{id:'fixture-page',time:Math.floor(Date.now()/1000),changes:[{field:'feed',value:{item:'comment',verb:'add',comment_id:body.commentId,post_id:'fixture-post',parent_id:body.parentId||'fixture-post',from:{id:'fixture-sender',name:body.username},message:body.text}}]}]}]));
          const out=await facebookCommentRehearsal({mode:'offline-rehearsal',repo,user,tenantId:m[1],pageId:'fixture-page',appSecret}).accept({rawBody,signature:'sha256='+createHmac('sha256',appSecret).update(rawBody).digest('hex')});return out.error?fail(res,out):json(res,out.duplicate?200:201,out);
        }
        const value={id:body.commentId,text:body.text,from:{id:'fixture-sender',username:body.username},media:{id:mediaId}};if(body.parentId!==undefined&&body.parentId!=='')value.parent_id=body.parentId;
        const rawBody=Buffer.from(JSON.stringify([{object:'instagram',entry:[{id:accountId,time:Math.floor(Date.now()/1000),field:'comments',value}]}]));
        const adapter=instagramCommentRehearsal({mode:'offline-rehearsal',repo,user,tenantId:m[1],accountId,appSecret}),out=await adapter.accept({rawBody,signature:'sha256='+createHmac('sha256',appSecret).update(rawBody).digest('hex')});
        return out.error?fail(res,out):json(res,out.duplicate?200:201,out);
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/comment-workflow\/post-products$/)){if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(!['GET','PUT'].includes(req.method))return json(res,405,{error:'طريقة غير مدعومة'});const out=await repo.commentPostProducts(user,m[1],req.method==='PUT'?await readBody(req)||{}:null);return out.error?fail(res,out):json(res,200,out);}
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/comment-workflow\/products$/)){if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(req.method!=='GET')return json(res,405,{error:'GET مطلوب'});const out=await repo.commentProducts(user,m[1]);return out.error?fail(res,out):json(res,200,out);}
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/comment-workflow(?:\/(preview))?$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        let out;
        if(req.method==='GET'&&!m[2])out=await repo.commentWorkflow(user,m[1]);
        else if(req.method==='PUT'&&!m[2])out=await repo.commentWorkflow(user,m[1],await readBody(req)||{});
        else if(req.method==='POST'&&m[2])out=await repo.commentWorkflow(user,m[1],null,await readBody(req)||{});
        else return json(res,405,{error:'طريقة غير مدعومة'});
        return out.error?fail(res,out):json(res,200,out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/comments$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listComments(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'GET مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/comments\/simulate$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.simulateComment(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if(m=path.match(/^\/api\/tenants\/([^/]+)\/comments\/([^/]+)\/regenerate$/)){if(!user)return json(res,401,{error:'سجّل الدخول الأول'});if(req.method!=='POST')return json(res,405,{error:'POST مطلوب'});const body=await readBody(req);if(!body||Object.keys(body).length)return json(res,400,{error:'لا تقبل إعادة التجهيز بيانات بديلة'});const out=await repo.regenerateCommentDrafts(user,m[1],m[2]);return out.error?fail(res,out):json(res,200,out);}
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/comments\/([^/]+)\/replies$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.draftCommentReply(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/comments\/([^/]+)\/replies\/([^/]+)\/post$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.postCommentReply(user, m[1], m[2], m[3]); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/timezone$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.canConfirmTimezone(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'POST') { const out = await repo.setTenantTimezone(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/bookings$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listBookings(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'POST') { const out = await repo.createBooking(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        return json(res, 405, { error: 'GET/POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/bookings\/([^/]+)\/(confirm|complete|no-show|cancel)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') {
          const act = { confirm: 'confirm', complete: 'complete', 'no-show': 'noShow', cancel: 'cancel' }[m[3]];
          const out = await repo.transitionBooking(user, m[1], m[2], act, await readBody(req) || {});
          return out.error ? fail(res, out) : json(res, 200, out);
        }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listServiceCatalog(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'طريقة غير مدعومة' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services\/([^/]+)\/(setup|availability|slots|blackouts)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (m[3] === 'setup' && req.method === 'GET') { const out = await repo.getServiceSetup(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (m[3] === 'availability' && req.method === 'POST') { const out = await repo.setServiceAvailability(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
        if (m[3] === 'slots' && req.method === 'GET') { const out = await repo.listServiceSlots(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (m[3] === 'blackouts' && req.method === 'POST') { const out = await repo.addServiceBlackout(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        return json(res, 405, { error: 'طريقة غير مدعومة' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services\/([^/]+)\/resources$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.listResources(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'POST') { const out = await repo.addResource(user, m[1], m[2], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        return json(res, 405, { error: 'طريقة غير مدعومة' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services\/resources\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.setResourceActive(user, m[1], m[2], (await readBody(req) || {}).active); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/services\/blackouts\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.toggleServiceBlackout(user, m[1], m[2], (await readBody(req) || {}).active); return out.error ? fail(res, out) : json(res, 200, out); }
        return json(res, 405, { error: 'POST مطلوب' });
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/automation\/rules$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.addAutomationRule(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 201, out); }
        if (req.method === 'GET') { const out = await repo.listAutomationRules(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/automation\/rules\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.toggleAutomationRule(user, m[1], m[2], (await readBody(req) || {}).enabled); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/mock-publishing(?:\/(policy|enqueue|run))?$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if ((req.method === 'GET' && !m[2]) || (req.method === 'POST' && m[2])) {
          const out = await repo.mockPublish(user, m[1], m[2] || 'state', req.method === 'POST' ? await readBody(req) || {} : {});
          return out.error ? fail(res, out) : json(res, 200, out);
        }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/content-calendar$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method !== 'GET') return json(res, 405, { error: 'GET مطلوب' });
        const out = await repo.contentCalendar(user, m[1], url.searchParams.get('month'));
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/manual-plans$/)) {
        if (!user) return json(res,401,{error:'Sign in first'});
        if (req.method !== 'POST') return json(res,405,{error:'POST required'});
        const out=await repo.createManualPlan(user,m[1],await readBody(req)||{});
        return out.error?fail(res,out):json(res,out.duplicate?200:201,out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/plans$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.generatePlan(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, out.duplicate ? 200 : 201, out); }
        if (req.method === 'GET') { const out = await repo.listPlans(user, m[1],{cursor:url.searchParams.get('cursor')}); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/plans\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getPlan(user, m[1], m[2]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/plans\/([^/]+)\/(approve|schedule)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') {
          const out = m[3] === 'approve' ? await repo.approvePlan(user, m[1], m[2]) : await repo.schedulePlan(user, m[1], m[2]);
          return out.error ? fail(res, out) : json(res, 200, out);
        }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/plans\/items\/([^/]+)\/(edit|approve|reject)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') {
          const body = await readBody(req) || {};
          const out = m[3] === 'edit' ? await repo.editPlanItem(user, m[1], m[2], body)
            : m[3] === 'reject' ? await repo.rejectPlanItem(user, m[1], m[2], { expectedVersion: body.expectedVersion })
            : await repo.approvePlanItem(user, m[1], m[2], { expectedVersion: body.expectedVersion });
          return out.error ? fail(res, out) : json(res, 200, out);
        }
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/ai\/caption$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'POST') { const out = await repo.generateCaption(user, m[1], await readBody(req) || {}); return out.error ? fail(res, out) : json(res, 200, out); }
      }

      // لوحة مالك المنصة
      if (path === '/api/platform/readiness' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.platformReadiness(user);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (path === '/api/platform/prompts') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.getPlatformPrompt(user); return out.error ? fail(res, out) : json(res, 200, out); }
        if (req.method === 'PUT') { const out = await repo.updatePlatformPrompt(user, await readBody(req)); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (path === '/api/platform/pricing' && req.method === 'PUT') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.setPlatformPrice(user, await readBody(req) || {});
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (path === '/api/platform/revenue' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.platformRevenue(user);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (path === '/api/platform/pricing' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.platformPricing(user);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (path === '/api/platform/topups' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.pendingTopups(user);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (path === '/api/platform/operations/reconcile' && req.method === 'POST') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const body = await readBody(req) || {};
        const out = await repo.reconcileStuckOperations(user, { olderThanMinutes: body.olderThanMinutes });
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if (m = path.match(/^\/api\/tenants\/([^/]+)\/usage-statement$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.usageStatement(user, m[1], { from: url.searchParams.get('from'), to: url.searchParams.get('to') }); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (path === '/api/platform/tenants' && req.method === 'GET') {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        const out = await repo.platformListTenants(user);
        return out.error ? fail(res, out) : json(res, 200, out);
      }
      if(m=path.match(/^\/api\/platform\/tenants\/([^/]+)\/operations$/)){
        if(!user)return json(res,401,{error:'سجّل الدخول الأول'});
        if(req.method!=='GET')return json(res,405,{error:'قراءة فقط'});
        const out=await repo.platformTenantOperations(user,m[1]);return out.error?fail(res,out):json(res,200,out);
      }
      if (m = path.match(/^\/api\/platform\/tenants\/([^/]+)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method === 'GET') { const out = await repo.platformTenantDetail(user, m[1]); return out.error ? fail(res, out) : json(res, 200, out); }
      }
      if (m = path.match(/^\/api\/platform\/topups\/([^/]+)\/(approve|reject)$/)) {
        if (!user) return json(res, 401, { error: 'سجّل الدخول الأول' });
        if (req.method !== 'POST') return json(res, 405, { error: 'POST مطلوب' });
        const out = await repo.decideTopup(user, m[1], m[2] === 'approve' ? 'approved' : 'rejected');
        return out.error ? fail(res, out) : json(res, 200, out);
      }

      if (req.method === 'GET' && !path.startsWith('/api/')) {
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (file.startsWith('sandbox-shopper') && (!shopperSandbox || process.env.NODE_ENV === 'production')) return json(res,404,{error:'غير موجود'});
        if (file.includes('..')) return json(res, 400, { error: 'مسار غير صالح' });
        if (/(^|\/)\.|\.(bak|orig|log|map|sql|sqlite|db|env)([.\-_]|$)|\.bak/i.test(file)) return json(res, 404, { error: 'غير موجود' });
        if (file === 'favicon.ico') { res.writeHead(204, SEC); return res.end(); }
        const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.webm': 'video/webm', '.png': 'image/png', '.svg': 'image/svg+xml', '.vtt': 'text/vtt; charset=utf-8', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.json': 'application/json' }[extname(file)] || 'application/octet-stream';
        try {
          const data = await readFile(join(__fu(new URL('../../web/public', import.meta.url)), file));
          const hdr = { 'content-type': mime, ...SEC, ...(mime.startsWith('text/html') ? { 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'" } : {}) };
          const textual = /^(text\/|application\/(json|manifest\+json)|image\/svg)/.test(mime);
          const cached = staticCache.get(file);
          let ent = cached && cached.src === data.length ? cached : null;
          if (!ent || !ent.raw.equals(data)) { ent = { src: data.length, raw: data, etag: '"' + _staticHash('sha1').update(data).digest('base64url').slice(0, 22) + '"', gz: null, br: null }; if (staticCache.size > 400) staticCache.clear(); staticCache.set(file, ent); }
          hdr.etag = ent.etag;
          hdr['cache-control'] = file === 'sw.js' || textual ? 'no-cache' : 'public, max-age=86400';
          if (textual) hdr.vary = 'Accept-Encoding';
          if ((req.headers['if-none-match'] || '') === ent.etag) { res.writeHead(304, { etag: ent.etag, 'cache-control': hdr['cache-control'], ...SEC }); return res.end(); }
          const ae = String(req.headers['accept-encoding'] || '');
          let body = data;
          if (textual && data.length > 1024) {
            const _q=(n)=>{const m=new RegExp('(?:^|,)\\s*'+n+'\\s*(?:;\\s*q=([0-9.]+))?\\s*(?:,|$)','i').exec(ae);return !!m&&!(m[1]!==undefined&&!(parseFloat(m[1])>0));};
            if (_q('br')) { ent.br ||= brotliCompressSync(data, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } }); body = ent.br; hdr['content-encoding'] = 'br'; }
            else if (_q('gzip')) { ent.gz ||= gzipSync(data, { level: 6 }); body = ent.gz; hdr['content-encoding'] = 'gzip'; }
          }
          hdr['content-length'] = body.length;
          res.writeHead(200, hdr); return res.end(body);
        }
        catch { return json(res, 404, { error: 'غير موجود' }); }
      }
      json(res, 404, { error: 'غير موجود' });
    } catch (e) {
      if (e instanceof ProviderIngressContextError) return json(res,404,{error:'غير موجود'});
      if (e instanceof InsufficientBalance) return json(res, 402, { error: e.message, balance: e.balance, needed: e.needed });
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      // أخطاء قاعدة شائعة تُترجم لـ 4xx: لا 500 لمدخل معطوب أو تعارض فريد
      if (e && e.code === '23505') return json(res, 409, { error: 'موجود بالفعل — قيد فريد مكرر' });
      if (e && e.code === '23503') return json(res, 404, { error: 'مرجع غير موجود' });
      if (e && (e.code === '22003' || e.code === '22P02')) return json(res, 400, { error: 'قيمة رقمية خارج النطاق أو بصيغة غير صالحة' });
      json(res, 500, { error: 'خطأ داخلي' });
    }
  });
  server.headersTimeout=20000;server.requestTimeout=60000;server.keepAliveTimeout=5000;server.maxHeadersCount=64;
  return server;
}
