import{normalizeStudioPng}from'./studio-image.mjs';
import{MockArabicProvider}from'./providers/ai.mjs';
import{validateCampaign,campaignManifest}from'./campaign-preparation.mjs';
import{validateTemplate,templateManifest,defaultTemplate}from'./campaign-template.mjs';
import{validateRule,ruleManifest,simulateRules,validatePrefs,defaultPrefs,RULE_TEMPLATES}from'./budget-rules.mjs';
import {STUDIO_STAGES,validateBrief,stageTemplate} from './local-studio.mjs';
import {validateCommentConfig,commentPreview} from './comment-workflow.mjs';
import{customerNameCandidate}from'./customer-name-candidate.mjs';
import {CATALOG_CLARIFICATION} from './catalog-mention.mjs';
import {parseCatalogCsv, exportCatalogCsv, CATALOG_CSV_TEMPLATE} from './catalog-csv.mjs';
import { NABIH_SALES_PLAYBOOK } from './sales-playbook.mjs';
// طبقة المستودع: كل الوصول للبيانات. المعاملات الحرجة (الخصم، اعتماد الشحن) ذرّية.
import { newSecret, checkTotp, sealSecret, openSecret } from './totp.mjs';
import { randomBytes, createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
// scrypt يبقى فقط للمسار الانتقالي: التحقق من هاشات ما قبل 024 (ملح:ست عشري) عند أول دخول،
// ثم تُعاد كتابتها bcrypt داخل القاعدة. يُحذف مع غروب المسار الانتقالي (انظر الترحيل 025).
const scryptAsync = promisify(scrypt);
import { withCtx } from './db.mjs';
import { demoData } from './demo-data.mjs';
import { NABIH_DEFAULT_SALES_PROMPT, NABIH_SAFETY_BOUNDARY, SHIPPING_TABLE, SHIPPING_DEFAULT, TOPUP_VALIDITY_DAYS, TOPUP_PACKS, PRICE_TABLE, TRIAL_GRANT, SECTIONS, PLATFORM_ADMINS, INPUT_LIMITS, normalizePhone, isValidEgyptianMobile } from './config.mjs';
import { assembleSalesContext, orchestrateSalesReply } from './inference.mjs';
import { parseIcsFixture } from './providers/calendar-import.mjs';
import { minimizeMessage, draftCheck } from './providers/draft-guards.mjs';
import { getAiProvider } from './providers/ai.mjs';
import { computeSlots, isValidTimezone, localToUtcMs, wallToUtcMs } from './slots.mjs';

const id = (p) => `${p}_${randomBytes(9).toString('hex')}`;
const cryptoHash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
export const refundKey = (key) => 'sys:refund:' + cryptoHash(key);
// كلمات السر تُهشّ وتُتحقق داخل قاعدة البيانات (pgcrypto crypt bf) — دور المصادقة لا يقرأ الهاشات.
// الجلسات تُسكّ فقط عبر دوال definer بعد تحقق (login_user/complete_signup/change_password).
const hashToken = (t) => createHash('sha256').update(t).digest('hex');
export const tokenHash = hashToken;
const newToken = () => randomBytes(24).toString('hex');
// Ephemeral per-process cursor signer. Restart requires a fresh first page, never data authority.
const orderCursorSecret=randomBytes(32);

export class InsufficientBalance extends Error {
  constructor(balance, needed) { super('رصيد غير كافٍ'); this.balance = balance; this.needed = needed; }
}

// رفض محرف NUL في أي نص حر: قاعدة Postgres لا تقبله في text فيُفضي إلى 500 (مراجعة 20)
const hasNul = (v) => typeof v === 'string' && v.includes('\0');
const validShippingRegion=k=>typeof k==='string'&&k.trim()===k&&k.length>0&&k.length<=80&&!hasNul(k)&&!['__proto__','prototype','constructor'].includes(k);
const anyNul = (obj) => Object.values(obj || {}).some(hasNul);

// تحقق مشترك لحقول الأوردر التفصيلية (041/042): عنوان حتى 500، علامة مميزة 200، ملاحظات 1000،
// طرق الدفع اليدوية الثلاث (COD/فودافون كاش/إنستاباي)، ومرجع دفع يدّعيه العميل حتى 120.
// requireAddress لمدخل القناة (أوردر بلا عنوان لا يُشحن).
const PAYMENT_METHODS = ['cod', 'vodafone_cash', 'instapay'];
function validateOrderDetails({ addressDetails, landmark, notes, paymentMethod, paymentReference, requireAddress }) {
  if (anyNul({ addressDetails, landmark, notes, paymentMethod, paymentReference })) return 'نص غير مدعوم';
  if (addressDetails != null && (typeof addressDetails !== 'string' || addressDetails.length > 500))
    return 'العنوان التفصيلي نص حتى 500 حرف';
  if (requireAddress && (typeof addressDetails !== 'string' || !addressDetails.trim()))
    return 'العنوان التفصيلي مطلوب (حتى 500 حرف)';
  if (landmark != null && (typeof landmark !== 'string' || landmark.length > 200))
    return 'العلامة المميزة نص حتى 200 حرف';
  if (notes != null && (typeof notes !== 'string' || notes.length > 1000))
    return 'الملاحظات نص حتى 1000 حرف';
  if (paymentMethod != null && !PAYMENT_METHODS.includes(paymentMethod))
    return 'طرق الدفع: عند الاستلام أو فودافون كاش أو إنستاباي';
  if (paymentReference != null && (typeof paymentReference !== 'string' || paymentReference.length > 120))
    return 'مرجع الدفع نص حتى 120 حرف';
  return null;
}

// جولة 149: كشف حتمي موسوم mock لموقف رسالة المتسوق الأخيرة من إغلاق البيع.
// قاموس ثابت محافظ وليس استدلالًا تكيفيًا: أي التباس (ادعاء دفع، تفصيلة جديدة،
// منتج آخر، نفي) يعني «ليس تأكيدًا» — القيم المجمعة تبقى مقترحات حتى تأكيد صريح.
function detectClosingVerdict(body, quoteTitle, products) {
  const b = body || '';
  if (!b.trim()) return null;
  // ادعاء دفع (حوّلت/دفعت...) ليس موافقة على الشروط أبدًا — يحتاج تحقق التاجر
  if (/حوّلت|حولت|دفعت|بعتلك|أرسلت الفلوس|ارسلت الفلوس|التحويل تم/.test(b)) return 'payment_claim';
  // تفصيلة جديدة في الرسالة نفسها = تصحيح/استكمال، لا تأكيد
  if (/01[0-9]{9}/.test(normalizePhone(b))) return 'correction';
  if (Object.keys(SHIPPING_TABLE).some((g) => b.includes(g))) return 'correction';
  if (b.trim().length >= 10 && /شارع|عمارة|عنوان|دور|منطقة/.test(b)) return 'correction';
  if (/فودافون|[إا]نستاباي|كاش|عند الاستلام|اسمي/.test(b)) return 'correction';
  // منتج آخر من الكتالوج مذكور = موضوع جديد لا تأكيد
  if ((products || []).some((p) => p.title && p.title !== quoteTitle && b.includes(p.title))) return 'ambiguous';
  // تردد أو سؤال («تمام بس...»، استفسار) = لبس — يُعرض على التاجر ولا يُوجَّه
  if (/[؟?]/.test(b) || /(?:^|\s)(بس|لكن|استفسار|سؤال)(?:\s|$|[.!،؟])/.test(b)) return 'ambiguous';
  // النفي يُسقط أي كلمة تأكيد («مش متأكد» ليست تأكيدًا)
  if (/(?:^|\s)(مش|لأ|لا|استنى|استنا|وقف|الغي|ألغي)(?:\s|$|[.!،؟])/.test(b)) return null;
  if (/(?:^|\s)(تمام|أكد|اكد|أكدت|اكدت|تأكيد|تاكيد|موافق|موافقة|اتفقنا|متأكد)(?:\s|$|[.!،؟])/.test(b)) return 'confirm';
  return null;
}

// اختيار خانة حجز من كلام المتسوق (حتمي، جولة 152): إشارة ترتيبية («الأولى»...)
// إلى قائمة اللحظات الفريدة كما عُرضت في النص، أو اسم يوم (+ ساعة اختيارية) يطابق
// خانة واحدة فقط. اللبس (أكثر من خانة مطابقة) أو النفي = بلا اختيار.
function detectBookingSlotChoice(body, slots, timezone) {
  const b = (body || '').trim();
  if (!b) return null;
  if (/(?:^|\s)(مش|لأ|لا|استنى|استنا|وقف|الغي|ألغي)(?:\s|$|[.!،؟])/.test(b)) return null;
  const seen = new Set(); const uniq = [];
  for (const sl of slots || []) { const k = String(sl.startsAt); if (!seen.has(k)) { seen.add(k); uniq.push(sl); } }
  if (!uniq.length) return null;
  const ords = [
    { re: /الأولى|الاولى|(?:^|\s)الأول(?:\s|$|[.!،؟])|(?:^|\s)الاول(?:\s|$|[.!،؟])/, i: 0 },
    { re: /التانية|الثانية|(?:^|\s)التاني(?:\s|$|[.!،؟])|(?:^|\s)الثاني(?:\s|$|[.!،؟])/, i: 1 },
    { re: /التالتة|الثالثة|(?:^|\s)التالت(?:\s|$|[.!،؟])|(?:^|\s)الثالث(?:\s|$|[.!،؟])/, i: 2 },
    { re: /الرابعة|(?:^|\s)الرابع(?:\s|$|[.!،؟])/, i: 3 },
    { re: /الخامسة|(?:^|\s)الخامس(?:\s|$|[.!،؟])/, i: 4 },
  ];
  for (const o of ords) if (o.re.test(b)) return o.i < uniq.length ? uniq[o.i] : null;
  const dm = b.match(/الأحد|الاحد|الحد|الاثنين|الإثنين|الاتنين|الثلاثاء|التلاتاء|الثلت|التلت|الأربعاء|الاربعاء|الخميس|الجمعة|السبت/);
  if (!dm) return null;
  const norm = (s) => s.replace(/[أإآ]/g, 'ا');
  const want = norm(dm[0]);
  const hm = b.match(/(?:الساعة\s*)?([0-9٠-٩]{1,2})(?:\s*[:：]\s*[0-9٠-٩]{2})?\s*(صباحًا|صباحا|مساءً|مساء|ص|م)?/);
  const hourNum = hm ? parseInt(hm[1].replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))), 10) : null;
  const pmMarker = !!(hm && hm[3] && (hm[3] === 'م' || hm[3].startsWith('مساء')));
  const matches = uniq.filter((sl) => {
    const d = new Date(sl.startsAt);
    const wd = norm(new Intl.DateTimeFormat('ar-EG', { timeZone: timezone, weekday: 'long' }).format(d));
    if (wd !== want && !(want === 'الحد' && wd === 'الاحد')) return false;
    if (hourNum == null) return true;
    const h24 = parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).format(d), 10) % 24;
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    if (h12 !== hourNum) return false;
    if (hm && hm[3] && pmMarker !== (h24 >= 12)) return false;
    return true;
  });
  return matches.length === 1 ? matches[0] : null;
}

export class Repo {
  constructor(pools) {
    this.platform = pools.platformPool; this.admin = pools.adminPool; this.app = pools.appPool; this.auth = pools.authPool; }

  // سياق المستأجر الموقّع: التوقيع يأتي فقط من issueTenantContext (جلسة + عضوية متحققتان)
  // ويُرفق بالطلب عبر middleware؛ بلا توقيع صالح ترفض RLS ودوال الرصيد (migration 027).
  tc(user, tenantId) {
    return { userId: user.id, tenantId, tenantSig: user && user.sigTenant === tenantId ? user.tenantSig : null, sessionHash: user && user._sessionHash || null };
  }

  async issueTenantContext(token, tenantId) {
    if (!token || !tenantId) return null;
    const r = await this.auth.query('select issue_tenant_context($1, $2) as sig', [hashToken(token), tenantId]);
    return r.rows[0] ? r.rows[0].sig : null;
  }

  // --- المصادقة والحسابات (جداول عامة بدون RLS؛ التخويل في طبقة الـ API) ---
  async signup(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {error:400,message:'بيانات الحساب غير صالحة'};
    let {email,password,businessName,name=''}=input;
    if (![email,password,businessName,name].every(v=>typeof v==='string') || [email,password,businessName,name].some(hasNul)
      || email.length>320 || businessName.length>200 || name.length>200 || Buffer.byteLength(password,'utf8')>72)
      return {error:400,message:'استخدم نصًا صالحًا وكلمة سر لا تتجاوز 72 بايت UTF-8'};
    email = email.trim().toLowerCase();
    if (!email || !password || password.length < 8 || !businessName)
      return { error: 400, message: 'إيميل وكلمة سر 8 حروف على الأقل واسم نشاط مطلوبين' };
    if (PLATFORM_ADMINS.includes(email))
      return { error: 403, message: 'هذا البريد محجوز للإدارة' }; // إيميلات المشغّلين تُنشأ عبر التوفير فقط، ولا يمكن ادعاؤها من التسجيل العام
    const exists = await this.auth.query('select 1 from users where email = $1', [email]);
    if (exists.rowCount) return { error: 400, message: 'تعذّر إنشاء الحساب بالبيانات دي. لو عندك حساب بالفعل سجّل دخول بدل التسجيل.' }; // رسالة عامة: لا تكشف إن الإيميل مسجل (قرار المالك Nov 29)
    // أمن: التسجيل العام لا يمنح صلاحية مشغّل أبدًا — حتى لو طابق الإيميل قائمة PLATFORM_ADMINS.
    // منح الصلاحية يتم حصريًا عبر توفير مستقل (scripts/grant-operator.mjs بوصول مباشر لقاعدة البيانات).
    const user = { id: id('usr'), email, name };
    const tenantId = id('ten');
    const batchId = id('bat');
    const token = newToken();
    // التسجيل: الهاش داخل القاعدة (crypt bf)، وإنشاء النشاط والعضوية والدفعة التجريبية
    // وأول جلسة عبر دالة قاعدة بيانات ضيقة تفرض الثوابت — دور المصادقة لا يملك إدراجًا
    // مباشرًا على تلك الجداول ولا على sessions ولا قراءة للهاشات.
    await withCtx(this.auth, { userId: user.id, tenantId, isPlatform: true }, async (c) => {
      await c.query("insert into users (id, email, name, password_hash) values ($1,$2,$3, crypt($4, gen_salt('bf')))",
        [user.id, email, name, password]);
      // المنحة التجريبية بثوابت مفروضة داخل الدالة (20 نقطة/90 يومًا) — لا باراميترات من المتصل
      await c.query('select complete_signup($1,$2,$3,$4,$5,$6)',
        [user.id, tenantId, businessName, SECTIONS, batchId, hashToken(token)]);
    });
    return { userId: user.id, tenantId, token };
  }

  async logout(token) {
    if (token) await this.auth.query('select revoke_session($1)', [hashToken(token)]);
    return { ok: true };
  }

  // إبطال كل جلسات مستخدم (تغيير كلمة السر/ترقية مشغّل/اشتباه اختراق)
  async revokeAllSessions(userId) {
    await this.auth.query('select revoke_all_sessions($1)', [userId]);
    return { ok: true };
  }

  // ---- MFA (TOTP) للمشغّلين: الجدولان خلف قناة wakeel_auth فقط ----
  async mfaState(user) {
    const r = await this.auth.query('select enabled from user_mfa where user_id=$1', [user.id]);
    const enabled = !!r.rows[0]?.enabled, enrolling = !!r.rows[0] && !enabled;
    const v = enabled ? (await this.auth.query('select 1 from session_mfa where session_hash=$1 and user_id=$2', [user._sessionHash, user.id])).rowCount > 0 : false;
    return { enabled, enrolling, verified: v };
  }
  async mfaEnroll(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const st = await this.mfaState(user);
    if (st.enabled) return { error: 409, message: 'التحقق بخطوتين مفعّل بالفعل' };
    const secret = newSecret();
    await this.auth.query('insert into user_mfa (user_id, secret_enc) values ($1,$2) on conflict (user_id) do update set secret_enc=excluded.secret_enc, last_step=0', [user.id, sealSecret(secret)]);
    return { secret, otpauth: `otpauth://totp/OneNest:${encodeURIComponent(user.email)}?secret=${secret}&issuer=OneNest&digits=6&period=30` };
  }
  async mfaCheck(user, code, { confirm = false } = {}) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const r = await this.auth.query('select secret_enc, enabled, last_step from user_mfa where user_id=$1', [user.id]);
    const row = r.rows[0];
    if (!row || (confirm ? row.enabled : !row.enabled)) return { error: 409, message: 'حالة التحقق غير مناسبة' };
    let step = null; try { step = checkTotp(openSecret(row.secret_enc), String(code ?? ''), { lastStep: Number(row.last_step) }); } catch { step = null; }
    if (step === null) return { error: 401, message: 'الكود غير صحيح' };
    // رفض إعادة الاستخدام: الخطوة لازم تكون أكبر من آخر خطوة مقبولة، والتحديث ذري
    const u = await this.auth.query('update user_mfa set last_step=$2, enabled=true, enabled_at=coalesce(enabled_at,now()) where user_id=$1 and last_step<$2', [user.id, step]);
    if (!u.rowCount) return { error: 401, message: 'الكود غير صحيح' };
    await this.auth.query('insert into session_mfa (session_hash, user_id) values ($1,$2) on conflict (session_hash) do nothing', [user._sessionHash, user.id]);
    return { ok: true };
  }

  // ---- تصدير وحذف الحساب ----
  async exportAccount(user, tenantId) {
    const a = await this.access(user, tenantId, null);
    if (a.error) return a;
    if (a.role !== 'owner') return { error: 403, message: 'للمالك فقط' };
    const skip = new Set(['connector_credentials','connector_token_quarantine','connector_auth_attempts','sessions','user_mfa','session_mfa','db_secrets','app_settings']);
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const tabs = (await c.query(`select c.table_name t from information_schema.columns c join information_schema.tables tb on tb.table_schema=c.table_schema and tb.table_name=c.table_name and tb.table_type='BASE TABLE' where c.table_schema='public' and c.column_name='tenant_id' order by 1`)).rows.map((r) => r.t);
      const data = {}, notIncluded = [];
      for (const t of tabs) {
        if (skip.has(t)) { notIncluded.push(t); continue; }
        await c.query('savepoint ex');
        try {
          const r = await c.query(`select to_jsonb(x) as r from "${t}" x where tenant_id = $1 limit 20000`, [tenantId]);
          await c.query('release savepoint ex');
          if (r.rows.length) data[t] = r.rows.map((x) => x.r);
        } catch (e) { await c.query('rollback to savepoint ex'); notIncluded.push(t); }
      }
      return { exportedAt: new Date().toISOString(), account: { id: user.id, email: user.email, name: user.name }, tenantId, note: 'Local demo export. Secrets and connector tokens are never included. Tables listed in notIncluded were skipped (secret) or not readable by the app role.', notIncluded, data };
    });
  }
  async eraseAccount(user, input = {}) {
    if (!input || typeof input !== 'object' || typeof input.password !== 'string' || input.confirm !== 'احذف حسابي') return { error: 400, message: 'اكتب كلمة السر وعبارة التأكيد' };
    if (user.is_platform_admin) return { error: 403, message: 'حسابات المشغّلين لا تُحذف من هنا' };
    // إعادة تحقق بكلمة السر: جلسة مسروقة وحدها لا تكفي
    const probe = newToken();
    const r = await this.auth.query('select user_id from login_user($1,$2,$3)', [user.email.toLowerCase(), input.password, hashToken(probe)]);
    if (!r.rows[0]) return { error: 401, message: 'كلمة السر غير صحيحة' };
    await this.auth.query('select revoke_session($1)', [hashToken(probe)]).catch(() => {});
    const res = await this.app.query('select erase_account($1,$2) as r', [user.id, user._sessionHash]);
    return { ok: true, ...res.rows[0].r };
  }

  async login(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.email!=='string' || typeof input.password!=='string'
      || [input.email,input.password].some(hasNul) || input.email.length>320 || Buffer.byteLength(input.password,'utf8')>100000)
      return {error:400,message:'بيانات الدخول غير صالحة'};
    const {email,password}=input;
    // التحقق وسك الجلسة داخل القاعدة ذريًا (crypt بتكلفة متساوية لغير الموجود) —
    // التطبيق لا يقرأ الهاش ولا يدرج جلسة بلا تحقق ناجح.
    const token = newToken();
    const em = (email || '').trim().toLowerCase();
    const pw = password || '';
    const r = await this.auth.query('select user_id as "userId", must_change_password as "mustChangePassword" from login_user($1,$2,$3)',
      [em, pw, hashToken(token)]);
    if (r.rows[0]) return { userId: r.rows[0].userId, token, mustChangePassword: r.rows[0].mustChangePassword };
    // مسار انتقالي (الترحيل 026): حسابات scrypt القديمة لُفّت هاشاتها داخل bcrypt
    // بقناة المالك — الدخول يعيد حساب scrypt هنا ويمرر الناتج لـ login_user، فيبقى سك
    // الجلسة خلف تحقق crypt داخل القاعدة، ولا توجد أي دالة تعيد تعيين كلمة سر بلا تحقق.
    const salt = (await this.auth.query('select login_wrap_salt($1) as salt', [em])).rows[0]?.salt;
    // Equal failure-path work for ordinary, wrapped-legacy and unknown accounts.
    const workSalt=salt||'onenest-login-dummy-salt';
    const wrapped = workSalt + ':' + (await scryptAsync(pw, workSalt, 32)).toString('hex');
    const rw = await this.auth.query('select user_id as "userId", must_change_password as "mustChangePassword" from login_user($1,$2,$3)',
      [salt?em:'', wrapped, hashToken(token)]);
    if (!salt || !rw.rows[0]) return { error: 401, message: 'بيانات الدخول غير صحيحة' };
    return { userId: rw.rows[0].userId, token, mustChangePassword: rw.rows[0].mustChangePassword, wrappedLegacyHash: true };
  }

  // تغيير كلمة السر بعلم الحالية: يفرضه مسار التوفير (must_change_password) ويُتاح لأي مستخدم.
  // بعد التغيير تُلغى كل الجلسات الأخرى وتُصدر جلسة جديدة — كلمة قديمة مسربة لا تُبقي جلسات.
  async changePassword(user, input = {}) {
    if (!input || typeof input!=='object' || Array.isArray(input) || typeof input.currentPassword!=='string' || typeof input.newPassword!=='string'
      || [input.currentPassword,input.newPassword].some(hasNul) || Buffer.byteLength(input.newPassword,'utf8')>72 || Buffer.byteLength(input.currentPassword,'utf8')>100000)
      return {error:400,message:'كلمة السر الجديدة يجب ألا تتجاوز 72 بايت UTF-8'};
    const {currentPassword,newPassword}=input;
    if (!newPassword || newPassword.length < 8) return { error: 400, message: 'كلمة السر الجديدة 8 أحرف على الأقل' };
    // التحقق من الحالية والكتابة وإلغاء الجلسات وسك جلسة جديدة — كله داخل الدالة ذريًا.
    // حساب ملفوف (scrypt داخل bcrypt، ترحيل 026): الحالية تُحسب scrypt أولًا ليطابقها crypt،
    // والجديدة تُخزن bcrypt صرفًا داخل الدالة وتُزال راية اللف — ترقية كاملة عند التغيير.
    const token = newToken();
    const salt = (await this.auth.query('select login_wrap_salt((select email from users where id = $1)) as salt', [user.id])).rows[0]?.salt;
    const current = salt ? salt + ':' + (await scryptAsync(currentPassword || '', salt, 32)).toString('hex') : (currentPassword || '');
    const changed = await this.auth.query('select change_password($1,$2,$3,$4) as ok',
      [user.id, current, newPassword, hashToken(token)]);
    if (!changed.rows[0].ok) return { error: 401, message: 'كلمة السر الحالية غير صحيحة' };
    return { token, changed: true };
  }

  async userByToken(token) {
    if (!token) return null;
    const r = await this.auth.query(
      `select u.id, u.email, u.name, u.is_platform_admin, u.must_change_password from sessions s join users u on u.id = s.user_id
       where s.token = $1 and s.revoked_at is null and s.expires_at > now()`, [hashToken(token)]);
    return r.rows[0] || null;
  }

  // --- المستأجرون والعضويات ---
  async myTenants(user) {
    return withCtx(this.app, { userId: user.id, isPlatform: user.is_platform_admin, sessionHash: user._sessionHash || null }, async (c) => {
      const r = await c.query(
        `select t.id, t.business_name as "businessName", m.role, m.sections
         from tenants t join memberships m on m.tenant_id = t.id where m.user_id = $1`, [user.id]);
      return r.rows;
    });
  }

  async membership(user, tenantId) {
    const r = await withCtx(this.auth, { userId: user.id, sessionHash: user._sessionHash || null }, (c) =>
      c.query('select role, sections from memberships where tenant_id = $1 and user_id = $2', [tenantId, user.id]));
    return r.rows[0] || null;
  }

  // عضوية + قسم مطلوب: غير العضو 404، العضو الناقص القسم 403
  async access(user, tenantId, section) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner' && !m.sections.includes(section)) return { error: 403, message: 'قسم غير ممنوح لك' };
    return m;
  }

  async readAccess(user,tenantId,sections){
    const m=await this.membership(user,tenantId);if(!m)return{error:404,message:'غير موجود'};
    if(m.role!=='owner'&&!sections.some(x=>m.sections.includes(x)))return{error:403,message:'قسم غير ممنوح لك'};return m;
  }
  async inviteMember(user, tenantId, { email, sections }) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'للمالك فقط' };
    const bad = (sections || []).filter((s) => !SECTIONS.includes(s));
    if (bad.length) return { error: 400, message: 'أقسام غير معروفة', bad };
    const target = await this.auth.query('select id from users where email = $1', [(email || '').trim().toLowerCase()]);
    if (!target.rows[0]) return { error: 404, message: 'تعذّرت الدعوة. اتأكد من الإيميل، ومن إن الشخص عنده حساب وليس عضوًا بالفعل.' };
    try {
      await withCtx(this.app, this.tc(user, tenantId), async (c) => {
        await c.query('insert into memberships (tenant_id, user_id, role, sections) values ($1,$2,$3,$4)', [tenantId, target.rows[0].id, 'member', sections || []]);
      });
    } catch (e) {
      if (e.code === '23505') return { error: 404, message: 'تعذّرت الدعوة. اتأكد من الإيميل، ومن إن الشخص عنده حساب وليس عضوًا بالفعل.' };
      throw e;
    }
    return { ok: true };
  }

  // --- الرصيد والدفتر ---
  async balance(user, tenantId) {
    const a = await this.access(user, tenantId, 'billing');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        'select coalesce(sum(remaining),0)::float8 as balance from credit_batches where tenant_id = $1 and (expires_at is null or expires_at > now())', [tenantId]);
      return { balance: Math.round(r.rows[0].balance * 100) / 100 };
    });
  }

  // خصم ذرّي: مفتاح عدم التكرار يُدرج أولًا داخل نفس المعاملة؛
  // نفس المفتاح يتصادم على القيد الفريد وينتظر المنافس ثم يرجع بلا خصم مزدوج.
  // operation: عند تمريره يُدرج صف operations ضمن نفس معاملة الخصم — الخصم وأثره الذرّيّان معًا أو لا شيء
  async deduct(user, tenantId, { actionKey, idempotencyKey, payloadHash = null, operation = null }) {
    const a = await this.access(user, tenantId, 'billing');
    if (a.error) return a;
    const price = await this.effPrice(actionKey);
    if (!price) return { error: 400, message: 'عملية غير معروفة' };
    if (typeof idempotencyKey!=='string'||!idempotencyKey.trim()||idempotencyKey.length>512||hasNul(idempotencyKey)) return { error: 400, message: 'idempotencyKey نص من 1 إلى 512 حرف' };
    if (idempotencyKey.startsWith('sys:')) return { error: 400, message: 'بادئة مفتاح محجوزة للنظام' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const claimed = await c.query(
        'insert into idempotency_keys (tenant_id, key, payload_hash) values ($1,$2,$3) on conflict do nothing returning key', [tenantId, idempotencyKey, payloadHash]);
      if (!claimed.rowCount) {
        const prev = await c.query('select payload_hash, outcome from idempotency_keys where tenant_id=$1 and key=$2', [tenantId, idempotencyKey]);
        const p = prev.rows[0];
        if (payloadHash !== null && p.payload_hash !== null && p.payload_hash !== payloadHash)
          return { error: 409, message: 'نفس مفتاح العملية بمحتوى مختلف — غيّر المفتاح أو المحتوى' };
        if (p.outcome === 'refunded')
          return { error: 409, message: 'هذه العملية فشلت واستُردت سابقًا — المحاولة الجديدة تحتاج مفتاحًا جديدًا', refundedBefore: true };
        const b = await c.query('select coalesce(sum(remaining),0)::float8 as v from credit_batches where tenant_id=$1 and (expires_at is null or expires_at > now())', [tenantId]);
        return { balance: Math.round(b.rows[0].v * 100) / 100, duplicate: true };
      }
      // قراءة بلا قفل FOR UPDATE (يتطلب UPDATE المسحوب من دور التطبيق): القفل الحقيقي داخل
      // spend_credit — UPDATE ... where remaining >= take ذرّي، والخصمان المتزامنان يتسلسلان عليه
      const batches = await c.query(
        `select id, remaining::float8 as remaining from credit_batches
         where tenant_id = $1 and remaining > 0 and (expires_at is null or expires_at > now()) order by expires_at nulls last, created_at`, [tenantId]);
      const total = batches.rows.reduce((s, b) => s + b.remaining, 0);
      if (total < price.points) throw new InsufficientBalance(Math.round(total * 100) / 100, price.points);
      let left = price.points;
      for (const b of batches.rows) {
        const take = Math.min(b.remaining, left);
        if (take <= 0) continue;
        // الخصم والقيد عبر دالة definer مشتقة (نقصان فقط) — لا UPDATE/INSERT مباشر لدور التطبيق.
        // خصم متزامن آخر قد يسبقنا على الصف بين القراءة والتنفيذ: رفض الدالة يُترجم لرصيد غير كافٍ نظيف
        try {
          await c.query('select spend_credit($1,$2,$3,$4,$5)', [tenantId, b.id, take, actionKey, idempotencyKey]);
        } catch (e) {
          if (String(e.message).includes('spend_credit: insufficient batch remaining'))
            throw new InsufficientBalance(Math.round((total - (price.points - left)) * 100) / 100, price.points);
          throw e;
        }
        left = Math.round((left - take) * 100) / 100;
        if (left <= 0) break;
      }
      if (operation)
        // مهلة إيجار 5 دقائق: عمل جارٍ بطيء لا يُشبه انقطاعًا قبل انقضائها
        await c.query(
          `insert into operations (id, tenant_id, kind, idempotency_key, payload_hash, status, charged_points, lease_expires_at)
           values ($1,$2,$3,$4,$5,'charged',$6, now() + interval '5 minutes')`, [id('op'), tenantId, operation.kind, idempotencyKey, payloadHash, price.points]);
      await c.query("update idempotency_keys set outcome = 'charged' where tenant_id=$1 and key=$2", [tenantId, idempotencyKey]);
      return { balance: Math.round((total - price.points) * 100) / 100, priceStatus: price.status };
    });
  }

  async requestTopup(user, tenantId, { points, note }) {
    const a = await this.access(user, tenantId, 'billing');
    if (a.error) return a;
    if (!TOPUP_PACKS.includes(points)) return { error: 400, message: 'باقة غير معروفة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // الإدراج عبر definer يفرض pending_review — دور التطبيق لا يملك كتابة مباشرة على topups
      const topupId = id('top');
      await c.query('select request_topup($1,$2,$3,$4)', [tenantId, points, note || '', topupId]);
      const r = await c.query('select id, status, created_at as "createdAt" from topups where id = $1', [topupId]);
      return { topup: r.rows[0] };
    });
  }

  async myTopups(user, tenantId, {cursor=null}={}) {
    const a = await this.access(user, tenantId, 'billing');
    if (a.error) return a;
    let boundary=null,asOf=new Date().toISOString();const key=createHmac('sha256',orderCursorSecret).update('topups:'+user._sessionHash).digest();
    if(cursor){try{if(typeof cursor!=='string'||cursor.length>2048||cursor.split('.').length!==2)throw Error();const [data,sig]=cursor.split('.'),expected=createHmac('sha256',key).update(data).digest('hex');if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))throw Error();const x=JSON.parse(Buffer.from(data,'base64url'));if(x.tenant!==tenantId||typeof x.asOf!=='string'||Number.isNaN(Date.parse(x.asOf))||typeof x.at!=='string'||Number.isNaN(Date.parse(x.at))||!/^top_[0-9a-f]{18}$/.test(x.id))throw Error();boundary=x;asOf=x.asOf;}catch{return{error:400,message:'مؤشر شحنات غير صالح'};}}

    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query("set local statement_timeout='3000ms'");
      const r = await c.query(
        `select p.id,p.created_at::text as "cursorAt",p.created_at as "createdAt",p.points,p.note,p.status
         from topups p where p.tenant_id=$4 and p.created_at<=$1::timestamptz and ($2::timestamptz is null or (p.created_at,p.id)<($2::timestamptz,$3::text)) order by p.created_at desc,p.id desc limit 51`, [asOf,boundary?.at||null,boundary?.id||null,tenantId]);
      const rows=r.rows.slice(0,50);let nextCursor=null;if(r.rows.length>50){const last=rows.at(-1),data=Buffer.from(JSON.stringify({tenant:tenantId,asOf,at:last.cursorAt,id:last.id})).toString('base64url');nextCursor=data+'.'+createHmac('sha256',key).update(data).digest('hex');}return{topups:rows.map(({cursorAt,...r})=>r),nextCursor,asOf,hasMore:r.rows.length>50};
    });
  }

  // --- لوحة مالك المنصة: مراجعة الشحنات ---
  // Effective price: owner override (platform_prices) over the config default. Never trusts client input.
  async effPrice(actionKey) {
    const base = PRICE_TABLE[actionKey]; if (!base) return null;
    try {
      const r = await this.app.query("select points::float8 as p from platform_prices where key=$1 and points is not null", ['action:' + actionKey]);
      if (r.rows[0] && Number.isFinite(r.rows[0].p)) return { ...base, points: r.rows[0].p, status: 'owner-set' };
    } catch { /* old database without the table: use defaults */ }
    return base;
  }
  async platformPricing(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const ov = (await this.platform.query("select key, points::float8 as points, egp::float8 as egp from platform_prices")).rows;
    const o = Object.fromEntries(ov.map((r) => [r.key, r]));
    return { readOnly: false,
      priceTable: Object.entries(PRICE_TABLE).map(([action, v]) => ({ action, defaultPoints: v.points, points: o['action:' + action]?.points ?? v.points, status: o['action:' + action]?.points != null ? 'owner-set' : v.status })),
      topupPacks: TOPUP_PACKS.map((points) => ({ points, egp: o['pack:' + points]?.egp ?? null })),
      topupValidityDays: TOPUP_VALIDITY_DAYS, trial: { ...TRIAL_GRANT }, source: 'platform_prices' };
  }
  async setPlatformPrice(user, body = {}) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const { kind, key, points, egp } = body;
    let k;
    if (kind === 'action') { if (typeof key !== 'string' || !Object.hasOwn(PRICE_TABLE, key)) return { error: 400, message: 'عملية غير معروفة' }; k = 'action:' + key; }
    else if (kind === 'pack') { if (!TOPUP_PACKS.includes(key)) return { error: 400, message: 'باقة غير معروفة' }; k = 'pack:' + key; }
    else return { error: 400, message: 'نوع غير معروف' };
    const num = (v, lo, hi) => v === null || v === undefined ? null : (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi && Math.round(v * 100) / 100 === v ? v : NaN);
    const np = kind === 'action' ? num(points, 0.05, 1000) : null, ne = kind === 'pack' ? num(egp, 0, 1000000) : null;
    if (Number.isNaN(np) || Number.isNaN(ne) || (kind === 'action' && np === null) || (kind === 'pack' && ne === null)) return { error: 400, message: 'قيمة غير صالحة (رقم بحد أقصى خانتين عشريتين وفي المدى المسموح)' };
    return withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) => {
      const old = (await c.query('select points::float8 as p, egp::float8 as e from platform_prices where key=$1', [k])).rows[0];
      await c.query('insert into platform_prices(key,points,egp,updated_by) values($1,$2,$3,$4) on conflict(key) do update set points=excluded.points, egp=excluded.egp, updated_by=excluded.updated_by, updated_at=now()', [k, np, ne, user.id]);
      await c.query('insert into platform_price_history(key,old_points,new_points,old_egp,new_egp,changed_by) values($1,$2,$3,$4,$5,$6)', [k, old?.p ?? null, np, old?.e ?? null, ne, user.id]);
      return { ok: true, key: k, points: np, egp: ne };
    });
  }
  async platformRevenue(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    return withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) => {
      const eg = new Map((await c.query("select key, egp::float8 as egp from platform_prices where key like 'pack:%'")).rows.map((r) => [Number(r.key.slice(5)), r.egp]));
      const t = (await c.query("select points, status, to_char(date_trunc('month', coalesce(decided_at, created_at)), 'YYYY-MM') as month, count(*)::int as n from topups group by 1,2,3 order by 3 desc")).rows;
      const months = {}; let pendingCount = 0, approvedPoints = 0, approvedEgp = 0, egpKnown = true;
      for (const r of t) {
        if (r.status === 'pending_review') { pendingCount += r.n; continue; }
        if (r.status !== 'approved') continue;
        const m = months[r.month] ||= { month: r.month, topups: 0, points: 0, egp: 0 };
        m.topups += r.n; m.points += r.points * r.n; approvedPoints += r.points * r.n;
        if (eg.get(r.points) == null) egpKnown = false; else { m.egp += eg.get(r.points) * r.n; approvedEgp += eg.get(r.points) * r.n; }
      }
      const used = (await c.query("select coalesce(sum(points),0)::float8 as v from ledger_entries where created_at > now() - interval '30 days' and points > 0")).rows[0].v;
      const stores = (await c.query('select count(*)::int as n from tenants')).rows[0].n;
      return { stores, pendingCount, approvedPoints, approvedEgp: egpKnown ? approvedEgp : null, egpNote: egpKnown ? null : 'set the EGP price of every pack to see revenue in EGP', months: Object.values(months).slice(0, 12), pointsUsedLast30Days: Math.round(used * 100) / 100 };
    });
  }

  async pendingTopups(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    return withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) => {
      const r = await c.query(
        `select p.id, p.points, p.note, p.status, p.created_at as "createdAt", t.business_name as "businessName"
         from topups p join tenants t on t.id = p.tenant_id where p.status = 'pending_review' order by p.created_at`);
      return { topups: r.rows };
    });
  }

  // اعتماد ذرّي وآمن ضد التكرار: التحديث المشروط يضمن أن قرارًا واحدًا فقط يمر،
  // وإنشاء دفعة الرصيد في نفس المعاملة (إما الاثنان معًا أو لا شيء).
  async decideTopup(user, topupId, decision) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    if (!['approved', 'rejected'].includes(decision)) return { error: 400, message: 'قرار غير معروف' };
    // القرار والسك ذريان في دالة واحدة بدور المنصة المستقل: صف معلق مقفل، نقاط من الصف،
    // ومصدر وحيد يمنع إعادة السك — سلطة الدور (session_user) لا متغير جلسة قابل للتزوير.
    const ok = await withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) =>
      (await c.query('select decide_topup($1,$2,$3,$4) as ok', [topupId, decision, user.id, id('bat')])).rows[0].ok);
    if (!ok) return { error: 409, message: 'الطلب اتقرر قبل كده' };
    return { ok: true, status: decision };
  }

  // --- كشوف الاستخدام وقراءة المشغّل (099/P6): قراءات مشتقة فقط، لا تغيير حالة ---
  async usageStatement(user, tenantId, { from, to } = {}) {
    const a = await this.access(user, tenantId, 'billing');
    if (a.error) return a;
    // Explicit ISO contract: years0001..9999, exact valid calendar day,
    // optional clock00..23 with up to PostgreSQL microsecond precision and zone.
    const parseBound=v=>{
      if(v==null||v==='')return null;
      if(typeof v!=='string'||v.length>40)throw Error();
      const m=/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2}))?$/.exec(v);
      if(!m||+m[1]<1)throw Error();
      const day=v.slice(0,10);if(Number.isNaN(Date.parse(day))||new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)throw Error();
      if(m[4]!==undefined){if(+m[4]>23||+m[5]>59||+m[6]>59)throw Error();if(m[8]!=='Z'){const [h,min]=m[8].slice(1).split(':').map(Number);if(h>14||min>59||(h===14&&min!==0))throw Error();}}
      if(Number.isNaN(Date.parse(v)))throw Error();
      return m[4]===undefined?v+'T00:00:00Z':v;
    };
    let fromTs,toTs;try{fromTs=parseBound(from);toTs=parseBound(to);}catch{return{error:400,message:'نافذة زمنية غير صالحة'};}
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query("set local timezone='UTC'");
      const out = (await c.query('select usage_statement($1,$2) as r', [fromTs, toTs])).rows[0].r;
      return out.error ? { error: 400, message: out.error } : { statement: out };
    });
  }

  async platformListTenants(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const r = await withCtx(this.platform, { userId: user.id, isPlatform: true }, (c) =>
      c.query('select platform_list_tenants() as r'));
    return { tenants: r.rows[0].r || [] };
  }

  async platformTenantDetail(user, tenantId) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    if (typeof tenantId !== 'string' || !/^[a-z0-9_]{1,40}$/.test(tenantId)) return { error: 404, message: 'مستأجر غير موجود' };
    const out = (await withCtx(this.platform, { userId: user.id, isPlatform: true }, (c) =>
      c.query('select platform_tenant_detail($1) as r', [tenantId]))).rows[0].r;
    return out.error ? { error: 404, message: out.error } : { detail: out };
  }

  async platformTenantOperations(user,tenantId){
    if(!user.is_platform_admin)return{error:403,message:'لمالك المنصة فقط'};
    if(typeof tenantId!=='string'||!/^[a-z0-9_]{1,40}$/.test(tenantId))return{error:404,message:'مستأجر غير موجود'};
    const out=await withCtx(this.platform,{userId:user.id,isPlatform:true},async c=>{await c.query("set local statement_timeout='3000ms'");return(await c.query('select platform_tenant_operations($1) r',[tenantId])).rows[0].r;});
    if(out.error)return{error:404,message:out.error};out.hasMore={};for(const key of ['operations','outbound','bookingConflicts']){out.hasMore[key]=out[key].length>50;out[key]=out[key].slice(0,50);}return{investigation:out};
  }

  // --- المنتجات والأوردرات (شريحة COD) ---
  async catalogImport(user, tenantId, action, body = {}) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    if (action === 'export') return withCtx(this.app, this.tc(user, tenantId), async c => {
      const result = (await c.query(`select
        (select jsonb_agg(row_to_json(p)) from (select title,price,stock,low_stock_threshold as "lowStockThreshold" from products where tenant_id=$1 and status='active' and kind='goods' order by title,id limit 201) p) as goods,
        (select count(*)::int from products where tenant_id=$1 and status='active' and kind='service') as services`,[tenantId])).rows[0];
      const out=exportCatalogCsv(result.goods||[]);
      return out.error?out:{...out,goodsOnly:true,currency:'EGP',excludedServices:result.services,localOnly:true};
    });
    if (action === 'template') return { csv: CATALOG_CSV_TEMPLATE, goodsOnly: true, currency: 'EGP' };
    if (action === 'preview') {
      const parsed = parseCatalogCsv(body.csv);
      if (parsed.error) return parsed;
      return withCtx(this.app, this.tc(user, tenantId), async c => {
        const titles = parsed.rows.map(r => r.title);
        const existing = await c.query('select title from products where tenant_id=$1 and title=any($2::text[])', [tenantId,titles]);
        if (existing.rows.length) return {error:409,code:'catalog_title_exists',message:'اسم موجود في الكتالوج. الاستيراد يضيف فقط ولا يغيّر المنتجات الموجودة'};
        const importId = id('imp');
        await c.query('insert into catalog_imports(id,tenant_id,actor_id,session_hash,rows) values($1,$2,$3,$4,$5)', [importId,tenantId,user.id,user._sessionHash,JSON.stringify(parsed.rows)]);
        return {importId, rows:parsed.rows, count:parsed.rows.length, goodsOnly:true, currency:'EGP', expiresInMinutes:15};
      });
    }
    if (action !== 'commit' || typeof body.importId !== 'string' || !/^imp_[a-f0-9]{18}$/.test(body.importId))
      return {error:400,message:'معرّف معاينة صالح مطلوب'};
    return withCtx(this.app, this.tc(user, tenantId), async c => {
      const batch = (await c.query('select * from catalog_imports where id=$1 for update',[body.importId])).rows[0];
      if (!batch) return {error:404,message:'المعاينة غير موجودة في الجلسة الحالية'};
      if (batch.result) return {...batch.result,replayed:true};
      if (new Date(batch.expires_at).getTime() <= Date.now()) return {error:409,code:'catalog_preview_expired',message:'انتهت المعاينة. راجع الملف من جديد'};
      // Serialize against manual creation before the existence check. Manual creation
      // still permits repeated titles by its established contract after this commit.
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
      const exists = await c.query('select id from products where tenant_id=$1 and title=any($2::text[])',[tenantId,batch.rows.map(r=>r.title)]);
      if (exists.rows.length) return {error:409,code:'catalog_changed',message:'اتغير الكتالوج. راجع الملف من جديد، لم يُضف أي صف'};
      const productIds=[];
      for (const row of batch.rows) {
        const pid=id('prd');
        await c.query('insert into products(id,tenant_id,title,price,stock,low_stock_threshold) values($1,$2,$3,$4,$5,$6)',[pid,tenantId,row.title,row.price,row.stock,row.lowStockThreshold]);
        productIds.push(pid);
      }
      const result={importId:batch.id,created:productIds.length,productIds,localOnly:true,currency:'EGP'};
      await c.query('update catalog_imports set result=$1 where id=$2',[JSON.stringify(result),batch.id]);
      return result;
    });
  }

  async addProduct(user, tenantId, { title, price, stock, kind = 'goods', durationMinutes, bufferMinutes = 0, capacityPerSlot = 1, bookingWindowDays = 30 }) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    if (typeof title !== 'string' || !title.trim() || title.trim().length > INPUT_LIMITS.title)
      return { error: 400, message: `اسم المنتج نص من 1 إلى ${INPUT_LIMITS.title} حرف` };
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > INPUT_LIMITS.priceMax)
      return { error: 400, message: 'السعر رقم موجب محدود مطلوب' };
    if (!['goods', 'service'].includes(kind)) return { error: 400, message: 'نوع غير معروف' };
    // حدود حقول الخدمة تُتحقق دائمًا قبل القاعدة — لا اعتماد على أخطاء CHECK
    if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120)
      return { error: 400, message: 'الفاصل الزمني من 0 إلى 120 دقيقة' };
    if (!Number.isInteger(capacityPerSlot) || capacityPerSlot < 1 || capacityPerSlot > 50)
      return { error: 400, message: 'السعة لكل خانة من 1 إلى 50' };
    if (!Number.isInteger(bookingWindowDays) || bookingWindowDays < 1 || bookingWindowDays > 180)
      return { error: 400, message: 'نافذة الحجز من 1 إلى 180 يومًا' };
    if (kind === 'service') {
      if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480)
        return { error: 400, message: 'مدة الخدمة بالدقائق من 5 إلى 480 مطلوبة' };
      stock = 0; // المخزون للسلع فقط
    } else {
      if (durationMinutes !== undefined && durationMinutes !== null)
        return { error: 400, message: 'المدة للخدمات فقط — منتج سلعي بلا مدة' };
      if (!Number.isInteger(stock) || stock < 0 || stock > INPUT_LIMITS.stockMax)
        return { error: 400, message: `المخزون عدد صحيح من 0 إلى ${INPUT_LIMITS.stockMax}` };
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['catalog:'+tenantId]);
      const r = await c.query(
        `insert into products (id, tenant_id, title, price, stock, kind, duration_minutes, buffer_minutes, capacity_per_slot, booking_window_days)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         returning id, title, price::float8 as price, stock, status, kind, duration_minutes as "durationMinutes"`,
        [id('prd'), tenantId, title.trim(), price, stock, kind,
         kind === 'service' ? durationMinutes : null, bufferMinutes, capacityPerSlot, bookingWindowDays]);
      return { product: r.rows[0] };
    });
  }

  async listProducts(user, tenantId) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(`select id, title, price::float8 as price, stock, status, kind, duration_minutes as "durationMinutes",
        capacity_per_slot as "capacityPerSlot", low_stock_threshold as "lowStockThreshold", cost::float8 as cost,
        (low_stock_threshold is not null and stock <= low_stock_threshold) as "lowStock"
        from products where status = 'active' order by created_at desc limit 1000`);
      return { products: r.rows };
    });
  }

  async updateProduct(user, tenantId, productId, { title, price, stock, lowStockThreshold, durationMinutes, expected, cost }) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    if (durationMinutes !== undefined && (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480)) return {error:400,message:'مدة الخدمة من 5 إلى 480 دقيقة'};
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > INPUT_LIMITS.title)) return {error:400,message:'اسم صالح ومحدود مطلوب'};
    if ((price !== undefined && (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > INPUT_LIMITS.priceMax)) || (stock !== undefined && (!Number.isInteger(stock) || stock < 0 || stock > INPUT_LIMITS.stockMax)))
      return { error: 400, message: 'قيم غير صالحة — السعر والمخزون لا يقبلان السالب' };
    if (lowStockThreshold !== undefined && lowStockThreshold !== null && (!Number.isInteger(lowStockThreshold) || lowStockThreshold < 0))
      return { error: 400, message: 'حد التنبيه عدد صحيح صفر أو أكثر — أو null للإلغاء' };
    if (cost !== undefined && cost !== null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > INPUT_LIMITS.priceMax)) return { error: 400, message: 'التكلفة رقم صفر أو أكثر — أو null للإلغاء' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // مراجعة 153: السعر من شروط الحجز المعروضة على المتسوق — كاتبه يتقاسم قفل
      // المنتج الاستشاري نفسه الذي يُسلسل فحص+إدراج الحجز (_createBookingCore)،
      // فلا قراءة شروط←إدراج تتسابق مع تغيير السعر: أيهما أخذ القفل أولًا يُلزم
      // الآخر (الكاتب ينتظر الالتزام الجاري، أو الالتزام يقرأ الشروط الجديدة
      // ويرفض expect المتقادم بـ 409 terms_changed بلا كتابة).
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + productId]);
      const current = (await c.query(`select kind,title,price::float8 as price,stock,duration_minutes as "durationMinutes" from products where id=$1 and status='active' for update`, [productId])).rows[0];
      if (!current) return {error:404,message:'منتج غير موجود'};
      if (expected !== undefined && (!expected || typeof expected !== 'object' || (expected.title !== undefined && expected.title !== current.title) || (expected.durationMinutes !== undefined && expected.durationMinutes !== current.durationMinutes) || expected.price !== current.price || (current.kind !== 'service' && expected.stock !== current.stock))) return {error:409,code:'catalog_edit_stale',message:'اتغيرت قيم المنتج. أعد تحميله وراجع القيم قبل الحفظ'};
      if (durationMinutes !== undefined && current.kind !== 'service') return {error:400,message:'المدة للخدمات فقط'};
      if (durationMinutes !== undefined && expected?.durationMinutes === undefined) return {error:400,message:'راجع مدة الخدمة الأصلية قبل تعديلها'};
      if (current.kind === 'service' && (stock !== undefined || lowStockThreshold !== undefined)) return {error:400,message:'المخزون وحد التنبيه للسلع فقط'};
      const r = await c.query(
        `update products set duration_minutes=coalesce($7,duration_minutes), title=coalesce($6,title), price = coalesce($2, price), stock = coalesce($3, stock),
           low_stock_threshold = case when $4::boolean then $5 else low_stock_threshold end,
           cost = case when $8::boolean then $9::numeric else cost end
         where id = $1 and status = 'active' returning id, title, price::float8 as price, stock, duration_minutes as "durationMinutes", low_stock_threshold as "lowStockThreshold", cost::float8 as cost`,
        [productId, price ?? null, stock ?? null, lowStockThreshold !== undefined, lowStockThreshold ?? null, title === undefined ? null : title.trim(),durationMinutes ?? null, cost !== undefined, cost ?? null]);
      if (!r.rowCount) return { error: 404, message: 'منتج غير موجود' };
      return { product: r.rows[0] };
    });
  }

  // تنبيهات نقص المخزون للوحة المالك: الأحداث تُفتح وتُغلق عبر trigger على
  // products (033) في نفس معاملة أي تغيير مخزون/حد/حالة — كل مسار حالي ومستقبلي
  // مغطى بنيويًا، وهذه قراءة خالصة بلا مسح كامل. إشعار داخل اللوحة فقط —
  // لا قناة إرسال خارجية بلا منحة.
  async stockAlerts(user, tenantId) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // stockAtOpen = لقطة المخزون الموثقة لحظة فتح الحدث (من سجل الأحداث نفسه)؛
      // stock = القيمة الحية الحالية من المنتج وقت القراءة — كلتاهما مصرَّح بهما.
      const r = await c.query(
        `select e.id, e.product_id as "productId", p.title,
                e.new_stock as "stockAtOpen", p.stock,
                e.threshold, e.opened_at as "openedAt", e.read_at as "readAt"
         from stock_alert_events e join products p on p.tenant_id = e.tenant_id and p.id = e.product_id
         where e.tenant_id = $1 and e.resolved_at is null
         order by e.opened_at desc`, [tenantId]);
      return { alerts: r.rows, unread: r.rows.filter((x) => !x.readAt).length, computedAt: new Date().toISOString() };
    });
  }

  // تعليم تنبيه كمقروء — idempotent: أول قراءة تثبّت read_at ولا تتغير بعدها.
  async markStockAlertRead(user, tenantId, alertId) {
    const a = await this.access(user, tenantId, 'products');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `update stock_alert_events set read_at = coalesce(read_at, now())
         where tenant_id = $1 and id = $2 and resolved_at is null returning id`, [tenantId, alertId]);
      if (!r.rowCount) return { error: 404, message: 'تنبيه غير موجود' };
      return { ok: true, id: r.rows[0].id };
    });
  }

  // ملخص أوردر: السعر والشحن والإجمالي تُحسب على الخادم فقط — أي سعر مرسل من العميل يُتجاهل.
  // لا يُخصم مخزون هنا؛ الحجز الفعلي عند التأكيد الصريح.
  async addOrder(user, tenantId, { productId, qty, customerName, phone, governorate = '', addressDetails, landmark, notes, paymentMethod, paymentReference, draftId, reviseOrderId, expectedTermsFingerprint, messageReview }) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if(reviseOrderId!=null){
      const m=await this.membership(user,tenantId);
      if(m?.role!=='owner')return{error:403,message:'تعديل ملخص قائم للمالك فقط'};
      if(typeof reviseOrderId!=='string'||!/^ord_[0-9a-f]{18}$/.test(reviseOrderId)||typeof expectedTermsFingerprint!=='string'||!expectedTermsFingerprint)
        return{error:400,message:'معرّف الأوردر وبصمة الشروط مطلوبان'};
      if(draftId!=null)return{error:400,message:'اختر تعديل أوردر أو مسودة جديدة فقط'};
    }
    if (!productId) return { error: 400, message: 'المنتج مطلوب' };
    if (anyNul({ productId, customerName, phone, governorate })) return { error: 400, message: 'نص غير مدعوم' };
    if (draftId != null && (typeof draftId !== 'string' || !draftId.trim() || draftId.length > 64 || hasNul(draftId)))
      return { error: 400, message: 'معرّف المسودة نص حتى 64 حرف' };
    if (!Number.isInteger(qty) || qty < 1 || qty > INPUT_LIMITS.qtyMax)
      return { error: 400, message: `الكمية عدد صحيح من 1 إلى ${INPUT_LIMITS.qtyMax}` };
    if (typeof customerName !== 'string' || !customerName.trim() || customerName.trim().length > INPUT_LIMITS.customerName)
      return { error: 400, message: `اسم العميل نص من 1 إلى ${INPUT_LIMITS.customerName} حرف` };
    const phoneNorm = normalizePhone(phone);
    if (!isValidEgyptianMobile(phoneNorm)) return { error: 400, message: 'رقم هاتف مصري غير صالح — الصيغة 01xxxxxxxxx' };
    if (typeof governorate === 'string') governorate = governorate.trim();
    if(typeof governorate!=='string')return{error:400,message:'محافظة غير صالحة'};
    const shipSupported=validShippingRegion(governorate);
    // محافظة فارغة = موجّه اختيار؛ قيمة غير معروفة = رفض صريح بالمدعوم (مراجعة 142)
    if (!shipSupported && !governorate)
      return { error: 400, message: 'اختر المحافظة من القائمة أولًا — الشحن يُحسب عليها' };
    if (!shipSupported) return { error: 400, message: 'محافظة غير مدعومة للشحن حاليًا — المدعوم: ' + Object.keys(SHIPPING_TABLE).join('، ') };
    const detailsErr = validateOrderDetails({ addressDetails, landmark, notes, paymentMethod, paymentReference, requireAddress: false });
    if (detailsErr) return { error: 400, message: detailsErr };
    const payMethod = paymentMethod || 'cod';
    // التحويلات اليدوية تنتظر تحقق المالك من حسابه الخاص — ادعاء العميل لا يحرّك الحالة
    const payStatus = payMethod === 'cod' ? 'unpaid' : 'awaiting_verification';
    try{return await withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const shippingConfig=await this._shippingConfig(c);
      const ship=shippingConfig.rates.find(r=>r.governorate===governorate)||{price:shippingConfig.defaultPrice};
      if(ship.price==null)return{error:400,message:'منطقة غير مدعومة قبل حفظ سعر الشحن الافتراضي'};
      if(reviseOrderId){
        await c.query('select authorize_order_revision()');
        const src=(await c.query('select source_conversation_id as cid from orders where id=$1',[reviseOrderId])).rows[0];
        if(src?.cid)await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['conversation:'+tenantId+':'+src.cid]);
      }
      const p = await c.query("select id, price, stock from products where id = $1 and status = 'active'", [productId]);
      if (!p.rowCount) return { error: 404, message: 'منتج غير موجود' };
      if (p.rows[0].stock < qty) return { error: 409, message: 'المخزون لا يكفي', stock: p.rows[0].stock };
      const ret = 'id, status, product_title_snapshot as "productTitle", unit_price::float8 as "unitPrice", shipping::float8 as shipping, total::float8 as total, terms_fingerprint as "termsFingerprint"';
      // مراجعة 21: هوية المسودة — إعادة الإرسال بنفس draftId تُحدّث المسودة القائمة
      // (ما دامت ملخصًا) بدل إنشاء أوردر ثانٍ. مسودة تأكدت/أُلغيت مغلقة للتعديل.
      const updateDraft = async (draftRowId) => {
        const cur = await c.query('select * from orders where id = $1 and tenant_id = $2 for update', [draftRowId, tenantId]);
        if (!cur.rowCount) return { error: 404, message: 'أوردر غير موجود' };
        if (cur.rows[0].status !== 'summary' && cur.rows[0].status !== 'customer_confirmed') return { error: 409, message: 'هذه المسودة تأكدت أو أُلغيت — ابدأ أوردرًا جديدًا', draftClosed: true };
        if(reviseOrderId&&cur.rows[0].terms_fingerprint!==expectedTermsFingerprint)
          return{error:409,message:'الملخص اتغير. أعد تحميل التفاصيل وراجعها قبل الحفظ'};
        if(reviseOrderId&&messageReview){
          if(typeof messageReview.messageId!=='string'||!/^\d+$/.test(String(messageReview.seq))||!Number.isSafeInteger(messageReview.revision))return{error:400,message:'مرجع مراجعة الرسائل غير صالح'};
          const ack=(await c.query('select acknowledge_order_messages($1,$2,$3,$4,$5) r',[reviseOrderId,messageReview.messageId,messageReview.seq,messageReview.revision,expectedTermsFingerprint])).rows[0].r;
          if(ack.error)return{error:409,message:'وصلت رسالة أحدث أو تغيّرت المراجعة. أعد تحميل الملخص والرسائل.'};
        }
        // مراجعة 22: تعديل المسودة يبطل افتراضات التأكيد والدفع السابقة. مراجعة 24:
        // الإبطال عند تغيّر فعلي فقط — إعادة حساب بلا أي تغيير لا تمسح تحقق المالك
        // ولا تأكيد العميل (تغيّر البصمة هو ما يبطلهما، وبلا تغيير تثبت البصمة).
        const o = cur.rows[0];
        const eq = (a, b) => (a ?? null) === (b ?? null);
        const termsChanged = !(eq(o.product_id, productId) && eq(o.qty, qty) && eq(o.customer_name, customerName.trim()) && eq(o.phone, phoneNorm)
          && eq(o.governorate, governorate) && eq(o.address_details, addressDetails?.trim() || null)
          && eq(o.landmark, landmark?.trim() || null) && eq(o.notes, notes?.trim() || null)
          && eq(o.payment_method, payMethod) && eq(o.payment_reference, paymentReference?.trim() || null)
          && Number(o.unit_price) === Number(p.rows[0].price) && Number(o.shipping) === Number(ship.price));
        // ما يخص المال: المنتج/الكمية/السعر/الشحن/الطريقة/مرجع ادعاء العميل — تغييرها يستلزم تحققًا جديدًا
        const payChanged = !(eq(o.product_id, productId) && eq(o.qty, qty) && eq(o.payment_method, payMethod)
          && eq(o.payment_reference, paymentReference?.trim() || null)
          && Number(o.unit_price) === Number(p.rows[0].price) && Number(o.shipping) === Number(ship.price));
        const r = await c.query(
          `update orders set product_id=$3, qty=$4::integer, customer_name=$5, phone=$6, governorate=$7,
             address_details=$8, landmark=$9, notes=$10, payment_method=$11, payment_reference=$12,
             unit_price=$13::numeric, shipping=$14::numeric, total=($13::numeric * $4::integer + $14::numeric), summary_at=now(),
             status = case when $15 then 'summary' else status end,
             payment_status = case when $16 then $17 else payment_status end,
             customer_confirmed_at = case when $15 then null else customer_confirmed_at end,
             payment_verified_at = case when $16 then null else payment_verified_at end,
             unpaid_override_by = case when $16 then null else unpaid_override_by end,
             unpaid_override_at = case when $16 then null else unpaid_override_at end
           where id=$1 and tenant_id=$2 returning ${ret}`,
          [draftRowId, tenantId, productId, qty, customerName.trim(), phoneNorm, governorate,
           addressDetails?.trim() || null, landmark?.trim() || null, notes?.trim() || null, payMethod,
           paymentReference?.trim() || null, p.rows[0].price, ship.price, termsChanged, payChanged, payStatus]);
        return { order: r.rows[0], shippingStatus: ship.status, draftExisting: true, termsChanged };
      };
      if(reviseOrderId)return updateDraft(reviseOrderId);
      if (draftId) {
        const ex = await c.query('select id from orders where tenant_id = $1 and client_draft_id = $2', [tenantId, draftId.trim()]);
        if (ex.rows[0]) return updateDraft(ex.rows[0].id);
      }
      // الحسابات المالية في SQL numeric — لا ضرب float في JS
      await c.query('savepoint order_draft');
      let r;
      try {
        r = await c.query(
          `insert into orders (id, tenant_id, product_id, qty, customer_name, phone, governorate, address_details, landmark, notes, payment_method, payment_status, payment_reference, status, unit_price, shipping, total, summary_at, client_draft_id)
           values ($1,$2,$3,$4::integer,$5,$6,$7,$8,$9,$10,$11,$12,$13,'summary',$14::numeric,$15::numeric,($14::numeric * $4::integer + $15::numeric),now(),$16)
           returning ${ret}`,
          [id('ord'), tenantId, productId, qty, customerName.trim(), phoneNorm, governorate,
           addressDetails?.trim() || null, landmark?.trim() || null, notes?.trim() || null, payMethod, payStatus,
           paymentReference?.trim() || null, p.rows[0].price, ship.price, draftId?.trim() || null]);
      } catch (e) {
        // سباق إرسالين متزامنين بنفس المسودة: الثاني يتحول لتحديث المسودة نفسها
        if (e.code === '23505' && draftId) {
          await c.query('rollback to savepoint order_draft');
          const ex = await c.query('select id from orders where tenant_id = $1 and client_draft_id = $2', [tenantId, draftId.trim()]);
          if (ex.rows[0]) return updateDraft(ex.rows[0].id);
        }
        throw e;
      }
      return { order: r.rows[0], shippingStatus: ship.status };
    });}catch(e){
      if(e.code==='22023'&&e.message==='fresh shopper consent required after review')return{error:409,code:'fresh_consent_required',message:'اعرض الملخص الحالي واطلب موافقة جديدة من العميل بعد مراجعة الرسائل.'};
      if(e.code==='22023'&&e.message==='order messages require review')return{error:409,code:'order_messages_review_required',message:'رسائل العميل بعد الملخص محتاجة مراجعة قبل تأكيد الطلب.'};
      if(e.code==='22023'&&e.message==='merchant payment method unavailable')return{error:409,code:'payment_method_unavailable',message:'طريقة الدفع لم تعد متاحة في المتجر. راجع الطرق الحالية قبل حفظ الملخص.'};
      throw e;
    }
  }

  // تحقق المالك من دفع تحويل يدوي (فودافون كاش/إنستاباي) بعد رؤية المبلغ في حسابه الخاص —
  // لا أتمتة ولا ادعاء عميل يحرّك هذه الحالة (042). verify متاح أيضًا لتحصيل COD.
  // تعليم الدفع قرار مالك حصرًا (مراجعة 21): عضو بقسم الأوردرات يجهّز ويشحن،
  // لكنه لا يعلّم وصول مال — ذلك بعد مراجعة الحساب البنكي الخاص بالمالك.
  async verifyOrderPayment(user, tenantId, orderId, { action, reference } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'تعليم الدفع للمالك فقط — بعد مراجعة حسابك البنكي' };
    if (!['verify', 'reject'].includes(action)) return { error: 400, message: 'الإجراء verify أو reject' };
    if (reference != null && (typeof reference !== 'string' || reference.length > 120 || hasNul(reference)))
      return { error: 400, message: 'مرجع الدفع نص حتى 120 حرف' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const cur = await c.query('select id, status, payment_status as ps from orders where id = $1 for update', [orderId]);
      const row = cur.rows[0];
      if (!row) return { error: 404, message: 'أوردر غير موجود' };
      if (row.status === 'canceled') return { error: 409, message: 'أوردر ملغي — لا يُعلَّم مدفوعًا ولا مرفوضًا' };
      if (action === 'verify') {
        if (row.ps === 'verified') return { order: { id: row.id, paymentStatus: 'verified' }, already: true };
        if (row.ps === 'rejected') return { error: 409, message: 'الدفع مرفوض — لا يمكن تحققه' };
        const r = await c.query(
          `update orders set payment_status = 'verified', payment_verified_at = now(),
             payment_reference = coalesce($2, payment_reference) where id = $1 returning id`,
          [orderId, reference?.trim() || null]);
        return { order: { id: r.rows[0].id, paymentStatus: 'verified' } };
      }
      if (row.ps === 'rejected') return { order: { id: row.id, paymentStatus: 'rejected' }, already: true };
      if (row.ps === 'verified') return { error: 409, message: 'الدفع متحقق بالفعل — لا يمكن رفضه' };
      const r = await c.query("update orders set payment_status = 'rejected' where id = $1 returning id", [orderId]);
      return { order: { id: r.rows[0].id, paymentStatus: 'rejected' } };
    });
  }

  // إلغاء أوردر في حالة الملخص قبل تأكيده — المخزون لم يُخصم بعد فلا تعويض
  async cancelOrder(user, tenantId, orderId) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `update orders set status = 'canceled' where id = $1 and status in ('summary','customer_confirmed') returning id, status`, [orderId]);
      if (!r.rowCount) {
        const cur = await c.query('select id, status from orders where id = $1', [orderId]);
        if (!cur.rows[0]) return { error: 404, message: 'أوردر غير موجود' };
        return cur.rows[0].status === 'canceled' ? { order: { id: orderId, status: 'canceled' }, already: true }
          : { error: 409, message: `لا يمكن إلغاء أوردر بحالة ${cur.rows[0].status} — الإلغاء قبل تأكيدك فقط` };
      }
      return { order: r.rows[0] };
    });
  }

  // تأكيد صريح ذرّي: يقفل الأوردر والمنتج، يتحقق من عدم تقادم الملخص (تغيّر السعر أو الإجمالي المتوقع)،
  // يخصم المخزون بتحديث مشروط، ويكون idempotent: إعادة التأكيد ترجع الحالة دون خصم مضاعف.
  async confirmOrder(user, tenantId, orderId, { expectedTotal, termsFingerprint, addressDetails, allowUnpaid } = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    // التأكيد التجاري يلزم الإجمالي المتوقع وبصمة الشروط الكاملة (مراجعة 23):
    // تعديل بنفس الإجمالي (هاتف/عنوان/طريقة دفع) يبقي الإجمالي صحيحًا — البصمة تكشفه
    if (typeof expectedTotal !== 'number' || !Number.isFinite(expectedTotal) || expectedTotal < 0)
      return { error: 400, message: 'expectedTotal إلزامي للتأكيد — الإجمالي الذي راجعه العميل بالضبط' };
    if (typeof termsFingerprint !== 'string' || !termsFingerprint.trim())
      return { error: 400, message: 'termsFingerprint إلزامي للتأكيد — بصمة الشروط من الملخص المعروض' };
    if (addressDetails != null) {
      const err = validateOrderDetails({ addressDetails, requireAddress: true });
      if (err) return { error: 400, message: err };
    }
    try{return await withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const source=(await c.query('select source_conversation_id as cid from orders where id=$1',[orderId])).rows[0];
      if(source?.cid)await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['conversation:'+tenantId+':'+source.cid]);
      const cur = await c.query(
        `select o.id, o.status, o.qty, o.unit_price, o.total, o.address_details, o.payment_method, o.payment_status, o.terms_fingerprint,
                p.id as pid, p.price as current_price, p.stock,
                (o.unit_price <> p.price) as price_changed,
                (o.total <> $2::numeric) as total_mismatch
         from orders o join products p on p.id = o.product_id where o.id = $1 for update of o, p`, [orderId, expectedTotal]);
      const row = cur.rows[0];
      if (!row) return { error: 404, message: 'أوردر غير موجود' };
      if (row.status === 'confirmed') return { order: { id: row.id, status: 'confirmed' }, already: true };
      if (row.status !== 'summary' && row.status !== 'customer_confirmed') return { error: 409, message: `لا يمكن تأكيد أوردر بحالة ${row.status}` };
      // قاعدة صريحة (مراجعة 21): «مؤكد» لا يعني «مدفوع». تأكيد تحويل يدوي غير متحقق
      // (أو مرفوض) يتطلب تجاوزًا صريحًا من المالك يوثّق أنه يشحن بلا تحصيل مؤكد.
      if (row.payment_method !== 'cod' && row.payment_status !== 'verified' && allowUnpaid !== true) {
        // (يُتحقق أدناه) التجاوز قرار مالك موثّق — ليس منفذًا واسعًا لأي عضو
        return { error: 409, message: row.payment_status === 'rejected'
          ? 'الدفع مرفوض — التأكيد هنا يعني الشحن بلا تحصيل؛ إن كان مقصودًا فأكّد تجاوز الدفع صراحةً من حساب المالك'
          : 'دفع التحويل غير متحقق بعد — علّم «وصل المبلغ» بعد مراجعة حسابك، أو أكّد تجاوز الدفع صراحةً من حساب المالك',
          unpaidTransfer: true, paymentStatus: row.payment_status };
      }
      // مراجعة 23: التجاوز يُوثَّق في تحديث التأكيد النهائي فقط — تأكيد يفشل لاحقًا
      // (سعر/إجمالي/مخزون) لا يجوز أن يترك الأوردر موسومًا «تجاوز مالك»
      const needsOverride = row.payment_method !== 'cod' && row.payment_status !== 'verified';
      if (needsOverride) {
        const m = await this.membership(user, tenantId);
        if (m.role !== 'owner') return { error: 403, message: 'تجاوز الدفع غير المتحقق للمالك فقط' };
      }
      // لا تأكيد لأوردر بلا عنوان قابل للشحن (مراجعة 20): العنوان يُستكمل مع التأكيد النهائي أو يُرفض
      const fillAddress = (!row.address_details || !row.address_details.trim()) ? (addressDetails?.trim() || null) : null;
      if ((!row.address_details || !row.address_details.trim()) && !fillAddress)
        return { error: 409, message: 'العنوان التفصيلي مطلوب قبل تأكيد الأوردر — مرّره مع التأكيد', needsAddress: true };
      if (row.price_changed)
        return { error: 409, message: 'السعر اتغير بعد الملخص — أعد إنشاء الملخص', stale: true };
      if (row.total_mismatch)
        return { error: 409, message: 'الإجمالي المتوقع لا يطابق الملخص الحالي — ملخص متقادم', stale: true };
      if (row.terms_fingerprint !== termsFingerprint.trim())
        return { error: 409, message: 'شروط الطلب تغيّرت منذ الملخص المعروض — أعد إنشاء الملخص', stale: true };
      const dec = await c.query('update products set stock = stock - $1 where id = $2 and stock >= $1 returning stock', [row.qty, row.pid]);
      if (!dec.rowCount) return { error: 409, message: 'المخزون لا يكفي عند التأكيد', stock: row.stock };
      await c.query(
        `update orders set status = 'confirmed',
           address_details = coalesce($2, address_details),
           unpaid_override_by = case when $3 then $4 else unpaid_override_by end,
           unpaid_override_at = case when $3 then now() else unpaid_override_at end
         where id = $1`, [orderId, fillAddress, needsOverride, user.id]);
      return { order: { id: row.id, status: 'confirmed' }, stockLeft: dec.rows[0].stock };
    });}catch(e){
      if(e.code==='22023'&&e.message==='fresh shopper consent required after review')return{error:409,code:'fresh_consent_required',message:'اعرض الملخص الحالي واطلب موافقة جديدة من العميل بعد مراجعة الرسائل.'};
      if(e.code==='22023'&&e.message==='order messages require review')return{error:409,code:'order_messages_review_required',message:'رسائل العميل بعد الملخص محتاجة مراجعة قبل تأكيد الطلب.'};
      if(e.code==='22023'&&e.message==='merchant payment method unavailable')return{error:409,code:'payment_method_unavailable',message:'طريقة الدفع لم تعد ضمن اختيار صاحب المتجر. حدّث ملخص الطلب بالطريقة المتاحة واعرضه للمراجعة قبل التأكيد.'};
      throw e;
    }
  }

  // بيانات استقبال التحويل (043): الكتابة للمالك فقط مع سجل تدقيق؛ القراءة لأي عضو
  // وللقناة (ليشاركها الوكيل مع العملاء). الدوال المحددة الصلاحية هي المسار الوحيد.
  async setPaymentInstructions(user, tenantId, { vodafoneCashNumber, instapayAddress, cashNote } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'بيانات استقبال التحويل للمالك فقط' };
    for (const v of [vodafoneCashNumber, instapayAddress, cashNote]) {
      if (v != null && (typeof v !== 'string' || hasNul(v))) return { error: 400, message: 'نص غير مدعوم' };
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select set_payment_instructions($1,$2,$3) as r', [vodafoneCashNumber ?? null, instapayAddress ?? null, cashNote ?? null]);
      const out = r.rows[0].r;
      return out.error ? { error: 400, message: out.error } : { instructions: out.instructions };
    });
  }

  async getPaymentInstructions(user, tenantId) {
    const m=await this.readAccess(user,tenantId,['orders','inbox','settings']);if(m.error)return m;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select get_payment_instructions() as r');
      return { instructions: r.rows[0].r || null };
    });
  }

  // سياسة التأكيد التلقائي (049): ضبطها مالك بجلسة موقعة عبر الدالة المحددة؛
  // القراءة لأي عضو؛ السجل للمالك. التنفيذ الفعلي في auto_confirm_if_policy بالقاعدة.
  async setAutoConfirmPolicy(user, tenantId, { enabled, maxTotal, perHourCap } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'سياسة التأكيد التلقائي للمالك فقط' };
    if (typeof enabled !== 'boolean') return { error: 400, message: 'التفعيل قيمة منطقية صريحة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select set_auto_confirm_policy($1,$2,$3) as r', [enabled, maxTotal ?? null, perHourCap ?? null]);
      const out = r.rows[0].r;
      return out.error ? { error: 400, message: out.error } : { policy: out.policy };
    });
  }

  async getAutoConfirmPolicy(user, tenantId) {
    const m=await this.readAccess(user,tenantId,['settings']);if(m.error)return m;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select get_auto_confirm_policy() as r');
      return { policy: r.rows[0].r };
    });
  }

  async getAutoConfirmLog(user, tenantId, limit = 20) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'سجل التأكيد التلقائي للمالك فقط' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select get_auto_confirm_log($1) as r', [limit]);
      return { log: r.rows[0].r?.log || [] };
    });
  }

  async getPaymentInstructionsAudit(user, tenantId) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'سجل التدقيق للمالك فقط' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select get_payment_instructions_audit() as r');
      return { audit: r.rows[0].r || [] };
    });
  }

  // قائمة المحافظات المدعومة للشحن — لمنتقي الواجهة بدل النص الحر (مراجعة 21)
  async _shippingConfig(c){return (await c.query('select merchant_shipping_rates() r')).rows[0].r;}
  async merchantShipping(user,tenantId,input=null){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    if(input&&(a.role!=='owner'))return{error:403,message:'تحديد رسوم الشحن لمالك المتجر فقط'};
    if(input&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.defaultPrice!=='number'||!Number.isFinite(input.defaultPrice)||input.defaultPrice<0||input.defaultPrice>100000||Math.abs(input.defaultPrice*100-Math.round(input.defaultPrice*100))>1e-6||!input.overrides||Object.keys(input.overrides).length>100||Array.isArray(input.overrides)||typeof input.overrides!=='object'||Object.entries(input.overrides).some(([k,v])=>!validShippingRegion(k)||typeof v!=='number'||!Number.isFinite(v)||v<0||v>100000||Math.abs(v*100-Math.round(v*100))>1e-6)))return{error:400,message:'رسوم شحن غير صالحة، حتى خانتين عشريتين'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const r=input?(await c.query('select set_merchant_shipping($1,$2,$3) r',[input.expectedRevision,input.defaultPrice,JSON.stringify(input.overrides)])).rows[0].r:await this._shippingConfig(c);return r.error?{error:409,message:'رسوم الشحن اتغيرت. أعد تحميلها قبل الحفظ.'}:r;});
  }
  async listShippingRates(user, tenantId) {
    const a = await this.access(user, tenantId, 'orders');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),c=>this._shippingConfig(c));
  }

  async listOrders(user, tenantId, {cursor=null}={}) {
    const a = await this.access(user, tenantId, 'orders');if(a.error)return a;
    let boundary=null,asOf=new Date().toISOString();const cursorKey=createHmac('sha256',orderCursorSecret).update(user._sessionHash||'').digest();
    if(cursor){try{if(typeof cursor!=='string'||cursor.length>2048||cursor.split('.').length!==2)throw Error();const [data,sig]=cursor.split('.');const expected=createHmac('sha256',cursorKey).update(data).digest('hex');if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))throw Error();const parsed=JSON.parse(Buffer.from(data,'base64url'));if(parsed.tenant!==tenantId||typeof parsed.asOf!=='string'||Number.isNaN(Date.parse(parsed.asOf))||typeof parsed.at!=='string'||Number.isNaN(Date.parse(parsed.at))||!/^ord_[0-9a-f]{18}$/.test(parsed.id))throw Error();asOf=parsed.asOf;boundary=parsed;}catch{return{error:400,message:'مؤشر أوردرات غير صالح'};}}

    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query("set local statement_timeout='3000ms'");
      const r = await c.query(
        `select o.id, o.created_at::text as "cursorAt", o.qty, o.customer_name as "customerName", o.phone, o.governorate, o.status, o.created_at as "createdAt",
                o.address_details as "addressDetails", o.landmark, o.notes, o.payment_method as "paymentMethod",
                o.payment_status as "paymentStatus", o.payment_reference as "paymentReference", o.payment_verified_at as "paymentVerifiedAt",
                o.unpaid_override_by as "unpaidOverrideBy", o.unpaid_override_at as "unpaidOverrideAt", o.terms_fingerprint as "termsFingerprint",
                o.source_channel_id as "sourceChannelId", o.source_conversation_id as "sourceConversationId", o.unit_price::float8 as "unitPrice", o.shipping::float8 as shipping, o.total::float8 as total, o.return_reason as "returnReason", o.carrier, o.tracking_no as "trackingNo", o.delivery_attempts as "deliveryAttempts", o.product_title_snapshot as "productTitle"
         from orders o join products p on p.id = o.product_id
         where o.tenant_id=$4 and o.created_at<=$1::timestamptz and ($2::timestamptz is null or (o.created_at,o.id)<($2::timestamptz,$3::text))
         order by o.created_at desc,o.id desc limit 51`,[asOf,boundary?.at||null,boundary?.id||null,tenantId]);
      const hasMore=r.rows.length>50,rows=r.rows.slice(0,50);let nextCursor=null;
      if(hasMore){const last=rows.at(-1),data=Buffer.from(JSON.stringify({tenant:tenantId,asOf,at:last.cursorAt,id:last.id})).toString('base64url');nextCursor=data+'.'+createHmac('sha256',cursorKey).update(data).digest('hex');}
      return {orders:rows.map(({cursorAt,...row})=>row),nextCursor,asOf,hasMore};
    });
  }

  // تفاصيل أوردر واحد (الجولة 60): قراءة فقط بنفس صلاحية قائمة الأوردرات.
  // يعرض الموافقة والدفع والمصدر بالحقول المخزنة فقط — لا يستنتج دفعًا ولا تسليمًا
  // ولا يحوّل بصمة الشروط إلى إثبات دفع. العزل بـ RLS تحت سياق المستأجر الموقّع.
  async orderDetails(user, tenantId, orderId) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if (typeof orderId !== 'string' || !/^ord_[0-9a-f]{18}$/.test(orderId)) return { error: 404, message: 'أوردر غير موجود' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select o.id, o.status, o.qty, o.unit_price::float8 as "unitPrice", o.shipping::float8 as shipping, o.total::float8 as total,
                o.created_at as "createdAt", o.summary_at as "summaryAt", o.customer_confirmed_at as "customerConfirmedAt",
                o.customer_name as "customerName", o.phone, o.governorate, o.address_details as "addressDetails", o.landmark, o.notes,
                o.payment_method as "paymentMethod", o.payment_status as "paymentStatus", o.payment_reference as "paymentReference",
                o.payment_verified_at as "paymentVerifiedAt", o.unpaid_override_by as "unpaidOverrideBy", o.unpaid_override_at as "unpaidOverrideAt",
                o.terms_fingerprint as "termsFingerprint", o.source_channel_id as "sourceChannelId",
                o.source_conversation_id as "sourceConversationId", o.source_quote_id as "sourceQuoteId", o.shopper_handle as "shopperHandle",
                o.client_draft_id as "clientDraftId", o.product_title_snapshot as "productTitle", p.id as "productId"
         from orders o join products p on p.id = o.product_id where o.id = $1`, [orderId]);
      if (!r.rows[0]) return { error: 404, message: 'أوردر غير موجود' };
      return { order: r.rows[0], messageReview:(await c.query('select get_order_message_review($1) r',[orderId])).rows[0].r, localOnly: true };
    });
  }

  // سجل العملاء (الجولة 82): تجميع من الأوردرات المسجلة برقم الهاتف كما هو.
  // تجميع عرضي فقط — ليس تأكيد هوية ولا دمج حسابات؛ نفس الاسم قد يكون أشخاصًا مختلفين.
  // مراجعة 82: حدود صريحة معلنة + ترقيم صفحات + تعادل حتمي + تمييز المسجل عن المدفوع الموثّق.
  // الإجمالي المسجل يشمل كل الحالات (مسودة/ملغاة)؛ المدفوع الموثّق payment_status='verified' فقط.
  // ترقيم مفتاحي مختلط الاتجاه: الوقت تنازلي والهاتف تصاعدي — الشرط الصريح (< للوقت، > للهاتف عند التعادل)
  // مع اقتطاع المللي ثانية في المفتاحين معًا حتى لا يفوت عميل متعادل عند حد الصفحة (مراجعة 84).
  async listCustomers(user, tenantId, { cursor = null, asOf = null } = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    // لقطة زمنية ثابتة: الترقيم يكمل على بيانات لحظة أول صفحة حتى لا يفوت عميل تحرّك للأمام بأوردر جديد.
    let snap = null;
    if (asOf != null) {
      const t = new Date(asOf);
      if (Number.isNaN(t.getTime()) || t.getTime() > Date.now() + 60000) return { error: 400, message: 'طابع لقطة غير صالح' };
      snap = t;
    }
    let cur = null;
    if (cursor != null) {
      if (!snap) return { error: 400, message: 'المؤشر يتطلب طابع اللقطة' };
      try {
        const d = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
        const t = new Date(d.t);
        if (typeof d.p !== 'string' || !d.p || d.p.length > 40 || Number.isNaN(t.getTime())) throw 0;
        cur = { t, p: d.p };
      } catch { return { error: 400, message: 'مؤشر تنقّل غير صالح' }; }
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const total = await c.query(
        'select count(*)::int as n from (select 1 from orders o where ($1::timestamptz is null or o.created_at <= $1::timestamptz) group by o.phone) g',
        [snap]);
      const snapSql = 'where ($3::timestamptz is null or o.created_at <= $3::timestamptz)';
      const r = await c.query(
        `select * from (select o.phone,
                (array_agg(o.customer_name order by o.created_at desc, o.id desc))[1] as "customerName",
                count(*)::int as "ordersCount",
                sum(o.total)::float8 as "totalRecorded",
                coalesce(sum(o.total) filter (where o.payment_status = 'verified'), 0)::float8 as "totalPaidVerified",
                count(*) filter (where o.status = 'canceled')::int as "canceledCount",
                max(o.created_at) as "lastOrderAt",
                (array_agg(o.status order by o.created_at desc, o.id desc))[1] as "lastStatus"
         from orders o ${snapSql} group by o.phone) g
         where ($1::timestamptz is null or date_trunc('milliseconds', g."lastOrderAt") < $1::timestamptz
                or (date_trunc('milliseconds', g."lastOrderAt") = $1::timestamptz and g.phone > $2::text))
         order by date_trunc('milliseconds', g."lastOrderAt") desc, g.phone asc limit 101`, [cur ? cur.t : null, cur ? cur.p : null, snap]);
      const truncated = r.rows.length > 100;
      const page = r.rows.slice(0, 100);
      const last = page[page.length - 1];
      const nextCursor = truncated && last
        ? Buffer.from(JSON.stringify({ t: last.lastOrderAt, p: last.phone }), 'utf8').toString('base64url') : null;
      return { customers: page, aggregatedFromRecordedOrders: true,
               totalCustomers: total.rows[0].n, asOf: (snap || new Date()).toISOString(), truncated, nextCursor };
    });
  }

  // أوردرات عميل واحد برقم هاتفه المسجل حرفيًا — نفس صلاحية قائمة الأوردرات.
  async listCustomerOrders(user, tenantId, phone, { cursor = null } = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if (typeof phone !== 'string' || !phone || phone.length > 40 || /[\u0000]/.test(phone)) return { error: 400, message: 'رقم هاتف غير صالح' };
    let cur = null;
    if (cursor != null) {
      try {
        const d = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
        const t = new Date(d.t), i = String(d.i);
        if (!i || i.length > 40 || Number.isNaN(t.getTime())) throw 0;
        cur = { t, i };
      } catch { return { error: 400, message: 'مؤشر تنقّل غير صالح' }; }
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select o.id, o.qty, o.status, o.created_at as "createdAt", o.payment_status as "paymentStatus",
                o.total::float8 as total, o.product_title_snapshot as "productTitle"
         from orders o join products p on p.id = o.product_id where o.phone = $1
           and ($2::timestamptz is null or (date_trunc('milliseconds', o.created_at), o.id) < ($2::timestamptz, $3::text))
         order by date_trunc('milliseconds', o.created_at) desc, o.id desc limit 51`, [phone, cur ? cur.t : null, cur ? cur.i : null]);
      const truncated = r.rows.length > 50;
      const page = r.rows.slice(0, 50);
      const last = page[page.length - 1];
      const nextCursor = truncated && last
        ? Buffer.from(JSON.stringify({ t: last.createdAt, i: last.id }), 'utf8').toString('base64url') : null;
      return { orders: page, truncated, nextCursor };
    });
  }

  // مساعد المالك: مطابقة كلمات على الخادم، قراءة فقط، بيانات حية، الصلاحيات من الأقسام. بلا ذكاء اصطناعي.
  async askAssistant(user, tenantId, question) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (typeof question !== 'string' || !question.trim()) return { error: 400, message: 'اكتب سؤالك' };
    const q = question.slice(0, 300).toLowerCase().replace(/[\u064b-\u065f\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    const has = (...w) => w.some((x) => q.includes(x));
    const can = (s) => m.role === 'owner' || m.sections.includes(s);
    const HELP = 'اسألني عن: أوردرات النهاردة، أوردرات مستنية تأكيد، مشحون عند الكوريير، مرتجع، المخزون الناقص، رصيد منتج بالاسم، الربح (للمالك). / Ask about: today orders, pending, with courier, returns, low stock, a product stock, profit (owner).';
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      if (has('ربح', 'profit', 'كاش', 'cash', 'courier', 'كوريير', 'شحن عند')) {
        if (m.role !== 'owner') return { answer: 'الربح والكاش للمالك فقط. / Owner only.' };
        const x = (await c.query(`select count(*) filter (where o.status='delivered')::int d, coalesce(sum(o.total) filter (where o.status='delivered'),0)::float8 rev,
          coalesce(sum(o.qty*p.cost) filter (where o.status='delivered' and p.cost is not null),0)::float8 cost,
          count(*) filter (where o.status='shipped')::int sh, coalesce(sum(o.total) filter (where o.status='shipped'),0)::float8 cash,
          count(*) filter (where o.status='delivered' and p.cost is null)::int nocost
          from orders o left join products p on p.id=o.product_id where o.created_at >= now() - interval '30 days'`)).rows[0];
        return { answer: `آخر 30 يوم (تقدير): مسلّم ${x.d} أوردر بإيراد ${x.rev} ج، تكلفة ${x.cost} ج، صافي تقديري ${Math.round((x.rev - x.cost) * 100) / 100} ج. عند الكوريير ${x.sh} أوردر بكاش ${x.cash} ج.${x.nocost ? ` (${x.nocost} أوردر منتجه من غير تكلفة)` : ''}` };
      }
      if (has('مرتجع', 'return', 'مرتجعات')) {
        if (!can('orders')) return { answer: 'قسم الأوردرات غير ممنوح لك. / Orders section not granted.' };
        const x = (await c.query(`select count(*)::int n from orders where status='returned' and created_at >= now() - interval '30 days'`)).rows[0];
        return { answer: `مرتجعات آخر 30 يوم: ${x.n}.` };
      }
      if (has('مستني', 'تاكيد', 'pending', 'جديد')) {
        if (!can('orders')) return { answer: 'قسم الأوردرات غير ممنوح لك. / Orders section not granted.' };
        const x = (await c.query(`select count(*)::int n from orders where status in ('summary','customer_confirmed')`)).rows[0];
        return { answer: `أوردرات مستنية تأكيد: ${x.n}.` };
      }
      if (has('اوردر', 'طلب', 'order', 'النهارده', 'today', 'مبيعات')) {
        if (!can('orders')) return { answer: 'قسم الأوردرات غير ممنوح لك. / Orders section not granted.' };
        const x = (await c.query(`select count(*)::int n, coalesce(sum(total) filter (where status<>'canceled'),0)::float8 t from orders where created_at >= date_trunc('day', now() at time zone 'Africa/Cairo') at time zone 'Africa/Cairo'`)).rows[0];
        return { answer: `النهاردة: ${x.n} أوردر مسجل، إجمالي غير الملغي ${x.t} ج.` };
      }
      if (has('مخزون', 'نواقص', 'ناقص', 'stock', 'low', 'رصيد')) {
        if (!can('products')) return { answer: 'قسم المنتجات غير ممنوح لك. / Products section not granted.' };
        const ps = (await c.query(`select title, stock, (low_stock_threshold is not null and stock <= low_stock_threshold) low from products where status='active' and kind<>'service' limit 1000`)).rows;
        const hit = ps.find((p) => q.includes(String(p.title).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه')));
        if (hit) return { answer: `رصيد ${hit.title}: ${hit.stock}${hit.low ? ' (تحت حد التنبيه)' : ''}.` };
        const low = ps.filter((p) => p.low);
        return { answer: low.length ? `تحت حد التنبيه (${low.length}): ` + low.slice(0, 8).map((p) => `${p.title} ${p.stock}`).join('، ') : 'مفيش منتجات تحت حد التنبيه. (لو مفيش حد تنبيه متحدد، مش هتظهر.)' };
      }
      return { answer: HELP, unknown: true };
    });
  }

  // مصفوفة انتقالات صريحة: confirmed → shipped/canceled، shipped → delivered/canceled،
  // delivered وcanceled نهائيتان. أي انتقال آخر 409. الإلغاء قبل التسليم يرجّع المخزون ذرّيًا.
  async setOrderStatus(user, tenantId, orderId, status, extra = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if (!['shipped', 'delivered', 'canceled', 'returned'].includes(status)) return { error: 400, message: 'حالة غير معروفة — المتاح: shipped / delivered / canceled / returned' };
    const REASONS = ['refused', 'not_reachable', 'damaged', 'changed_mind', 'other'];
    let reason = null, restock = true;
    if (status === 'returned') {
      reason = extra && extra.reason;
      if (!REASONS.includes(reason)) return { error: 400, message: 'سبب المرتجع مطلوب: refused / not_reachable / damaged / changed_mind / other' };
      restock = extra.restock === undefined ? reason !== 'damaged' : extra.restock;
      if (typeof restock !== 'boolean') return { error: 400, message: 'restock لازم true أو false' };
    }
    const NEXT = { confirmed: ['shipped', 'canceled'], shipped: ['delivered', 'canceled', 'returned'], delivered: ['returned'], canceled: [], returned: [] };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const cur = await c.query('select id, status, qty, product_id from orders where id = $1 for update', [orderId]);
      const row = cur.rows[0];
      if (!row) return { error: 404, message: 'أوردر غير موجود' };
      if (row.status === 'summary') return { error: 409, message: 'الأوردر لم يُؤكد بعد — أكّد الملخص أولًا' };
      if (row.status === status) return { order: { id: row.id, status }, already: true };
      if (!NEXT[row.status]?.includes(status))
        return { error: 409, message: `انتقال غير مسموح: ${row.status} → ${status}` };
      if (status === 'canceled' || (status === 'returned' && restock)) {
        // إلغاء أوردر مؤكد/مشحون أو مرتجع سليم يعيد المخزون ذرّيًا في نفس المعاملة
        await c.query('update products set stock = stock + $1 where id = $2', [row.qty, row.product_id]);
      }
      if (status === 'returned') {
        const r = await c.query('update orders set status = $1, return_reason = $2, returned_at = now(), restocked = $3 where id = $4 returning id, status, return_reason as "returnReason", restocked', [status, reason, restock, orderId]);
        return { order: r.rows[0] };
      }
      const r = await c.query('update orders set status = $1 where id = $2 returning id, status', [status, orderId]);
      return { order: r.rows[0] };
    });
  }

  // شحن الأوردر: شركة الشحن ورقم التتبع وعدد محاولات التسليم (تسجيل يدوي، بلا ربط حقيقي)
  async setOrderShipping(user, tenantId, orderId, input = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 400, message: 'بيانات غير صالحة' };
    const { carrier, trackingNo, attempts } = input;
    const okStr = (v, n) => v === undefined || v === null || (typeof v === 'string' && v.trim().length <= n && !/[\u0000-\u001f]/.test(v));
    if (!okStr(carrier, 40) || !okStr(trackingNo, 60)) return { error: 400, message: 'شركة الشحن أو رقم التتبع غير صالح' };
    if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 0 || attempts > 20)) return { error: 400, message: 'عدد المحاولات من 0 إلى 20' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `update orders set carrier = case when $2::boolean then nullif(trim($3),'') else carrier end,
                           tracking_no = case when $4::boolean then nullif(trim($5),'') else tracking_no end,
                           delivery_attempts = coalesce($6, delivery_attempts)
          where id = $1 and status in ('confirmed','shipped','delivered') returning id, status, carrier, tracking_no as "trackingNo", delivery_attempts as "deliveryAttempts"`,
        [orderId, carrier !== undefined, carrier ?? null, trackingNo !== undefined, trackingNo ?? null, attempts ?? null]);
      if (!r.rowCount) return { error: 409, message: 'الأوردر غير موجود أو لسه ملخص/ملغي — بيانات الشحن للأوردرات المؤكدة وما بعدها' };
      return { order: r.rows[0] };
    });
  }

  // تقرير COD: صافي ربح تقديري للأوردرات المسلّمة + المرتجع + الكاش عند شركة الشحن
  async codReport(user, tenantId, { days = 30 } = {}) {
    const a = await this.access(user, tenantId, 'orders');
    if (a.error) return a;
    if (a.role !== 'owner') return { error: 403, message: 'تقرير الربح للمالك فقط' };
    if (!Number.isInteger(days) || days < 1 || days > 365) return { error: 400, message: 'الفترة من 1 إلى 365 يوم' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select
           count(*) filter (where o.status = 'delivered')::int as "deliveredCount",
           coalesce(sum(o.total) filter (where o.status = 'delivered'), 0)::float8 as "deliveredRevenue",
           coalesce(sum(o.shipping) filter (where o.status = 'delivered'), 0)::float8 as "deliveredShipping",
           coalesce(sum(o.qty * p.cost) filter (where o.status = 'delivered' and p.cost is not null), 0)::float8 as "deliveredCost",
           count(*) filter (where o.status = 'delivered' and p.cost is null)::int as "deliveredWithoutCost",
           count(*) filter (where o.status = 'returned')::int as "returnedCount",
           count(*) filter (where o.status = 'returned' and o.restocked is false)::int as "returnedNotRestocked",
           coalesce(sum(o.qty * p.cost) filter (where o.status = 'returned' and o.restocked is false and p.cost is not null), 0)::float8 as "returnedLossCost",
           count(*) filter (where o.status = 'shipped')::int as "withCourierCount",
           coalesce(sum(o.total) filter (where o.status = 'shipped'), 0)::float8 as "withCourierCash"
         from orders o left join products p on p.id = o.product_id
         where o.created_at >= now() - ($1::int * interval '1 day')`, [days]);
      const x = r.rows[0];
      const reasons = (await c.query(`select return_reason as reason, count(*)::int n from orders where status='returned' and created_at >= now() - ($1::int * interval '1 day') group by 1 order by 2 desc`, [days])).rows;
      const couriers = (await c.query(`select coalesce(carrier,'غير محدد') as carrier, count(*)::int n, coalesce(sum(total),0)::float8 as cash from orders where status='shipped' group by 1 order by 3 desc`)).rows;
      const profit = x.deliveredRevenue - x.deliveredShipping * 0 - x.deliveredCost - x.returnedLossCost;
      const finished = x.deliveredCount + x.returnedCount;
      return { days, estimate: true, ...x, estimatedNetProfit: Math.round(profit * 100) / 100, returnRate: finished ? Math.round((x.returnedCount / finished) * 1000) / 10 : 0, returnReasons: reasons, cashByCourier: couriers,
        note: 'تقدير: إيراد المسلّم ناقص تكلفة المنتجات (اللي ليها تكلفة) وناقص تكلفة المرتجع التالف. مش شامل إعلانات أو مصاريف.' };
    });
  }

  // استرداد آلي بعد خصم ناجح وفشل لاحق (مثلاً مزود التوليد) —
  // عدم تكرار بمفتاح مستقل حتى لا يتضاعف التعويض، ودفعة تعويض موسومة kind=refund.
  // الاسترداد يقرأ المبلغ المجمّد من صف العملية (لا من سعر اليوم ولا من باراميتر المتصل)
  // ويحدّث حالة العملية ونتيجة مفتاح عدم التكرار داخل نفس المعاملة — كلها معًا أو لا شيء.
  async refund(tenantId, { idempotencyKey, refundOf, resolvedBy = 'system' }, pool = null, sigCtx = null) {
    if (!idempotencyKey.startsWith('sys:refund:')) return { error: 400, message: 'مفاتيح الاسترداد داخلية فقط' };
    if (!refundOf) return { error: 400, message: 'refundOf مطلوب — الاسترداد مرتبط بعملية أصلية' };
    const db = pool || this.app; // مسار التطبيق للاسترداد التلقائي، وقناة المنصة للتسوية
    // تحقق قبل الادعاء: فشل التحقق لا يترك مفتاح استرداد محجوزًا يمنع استردادًا صالحًا لاحقًا بنفس المفتاح.
    // العملية المكتملة (نُتجت وسلّمت) لا تُسترد — الاسترداد لعمليات الخصم العالقة فقط.
    // مسار التطبيق يحتاج توقيع مستأجر الطلب نفسه؛ قناة المنصة تدخل بشرط الدور (migration 027).
    const pre = await withCtx(db, { userId: sigCtx?.userId || 'system', tenantId, isPlatform: true, tenantSig: sigCtx?.tenantSig || null, sessionHash: sigCtx?.sessionHash || null }, async (c) => {
      const op = await c.query('select status from operations where tenant_id=$1 and idempotency_key=$2', [tenantId, refundOf]);
      if (!op.rows[0]) return { error: 404, message: 'العملية الأصلية غير موجودة — لا استرداد بلا مبلغ مجمّد موثق' };
      if (!['charged', 'failed_suspended'].includes(op.rows[0].status))
        return { error: 409, message: `العملية بحالة ${op.rows[0].status} — لا تُسترد` };
      return { ok: true };
    });
    if (pre.error) return pre;
    try {
      return await withCtx(db, { userId: sigCtx?.userId || 'system', tenantId, isPlatform: true, tenantSig: sigCtx?.tenantSig || null, sessionHash: sigCtx?.sessionHash || null }, async (c) => {
        const claimed = await c.query(
          'insert into idempotency_keys (tenant_id, key) values ($1,$2) on conflict do nothing returning key', [tenantId, idempotencyKey]);
        if (!claimed.rowCount) return { ok: true, duplicate: true };
        // السك والانتقال ذريان في دالة واحدة بقفل الصف: المبلغ من الصف المقفل، والتكرار/السباق
        // يرجع null بلا أثر — رمي الخطأ يتراجع بالمعاملة ويحرر المفتاح لإعادة المحاولة
        const rb = await c.query('select refund_operation($1,$2,$3,$4,$5)::float8 as amount',
          [tenantId, refundOf, id('bat'), idempotencyKey, resolvedBy]);
        const amount = rb.rows[0].amount;
        if (amount === null) {
          const race = new Error('operation state changed during refund');
          race.code = 'REFUND_RACE';
          throw race;
        }
        await c.query("update idempotency_keys set outcome = 'refunded' where tenant_id=$1 and key=$2", [tenantId, refundOf]);
        return { ok: true, refundedPoints: amount };
      });
    } catch (e) {
      if (e.code === 'REFUND_RACE') return { error: 409, message: 'حالة العملية تغيرت أثناء الاسترداد — أعد المحاولة' };
      throw e;
    }
  }

  // --- توليد كابشن عبر تجريد المزود: خصم ذرّي أولًا ثم توليد موسوم كـ mock ---
  // فشل المزود بعد الخصم يسترد المبلغ كاملًا تلقائيًا (مُختبر بمزود فاشل).
  async campaignPreparations(user,tenantId,campaignId=null,input=null){
    const access=await this.access(user,tenantId,'ads');if(access.error)return access;
    if(campaignId&&!/^cmp_[0-9a-f]{18}$/.test(campaignId))return{error:404,message:'تحضير غير موجود'};
    if(input&&(!['save','review'].includes(input.action)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0))return{error:400,message:'إجراء أو نسخة غير صالحة'};
    const preparation=input?.action==='save'?validateCampaign(input.preparation):null;
    if(input?.action==='save'&&!preparation)return{error:400,message:'راجع الحقول وروابط HTTPS والنصوص: من1إلى20إعلانًا بدون مفاتيح مكررة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!campaignId&&!input)return{items:(await c.query('select id,preparation,version,reviewed_version from campaign_preparations where tenant_id=$1 order by updated_at desc,id desc limit 50',[tenantId])).rows.map(campaignManifest),limit:50,localOnly:true};
      const row=campaignId?(await c.query('select * from campaign_preparations where id=$1 and tenant_id=$2 for update',[campaignId,tenantId])).rows[0]:null;
      if(campaignId&&!row)return{error:404,message:'تحضير غير موجود'};
      if(!input)return{item:campaignManifest(row)};
      if((row?.version||0)!==input.expectedVersion)return{error:409,message:'التحضير اتغير. أعد تحميله قبل الحفظ أو المراجعة'};
      if(input.action==='review'){if(!row)return{error:400,message:'احفظ التحضير أولًا'};await c.query('update campaign_preparations set reviewed_version=version,updated_at=now() where id=$1',[campaignId]);return{item:campaignManifest({...row,reviewed_version:row.version})};}
      const bid=row?.id||id('cmp'),version=(row?.version||0)+1;
      if(row)await c.query('update campaign_preparations set preparation=$2,version=version+1,reviewed_version=null,updated_at=now() where id=$1',[bid,JSON.stringify(preparation)]);
      else await c.query('insert into campaign_preparations(id,tenant_id,preparation)values($1,$2,$3)',[bid,tenantId,JSON.stringify(preparation)]);
      return{item:campaignManifest({id:bid,preparation,version,reviewed_version:null})};
    });
  }

  async campaignTemplates(user,tenantId,templateId=null,input=null){
    const access=await this.access(user,tenantId,'ads');if(access.error)return access;
    if(templateId&&!/^cpt_[0-9a-f]{18}$/.test(templateId))return{error:404,message:'قالب غير موجود'};
    if(input&&(!['save','delete'].includes(input.action)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0))return{error:400,message:'إجراء أو نسخة غير صالحة'};
    const template=input?.action==='save'?validateTemplate(input.template):null;
    if(input?.action==='save'&&!template)return{error:400,message:'راجع حقول القالب: الاسم، السن (18 إلى 65)، الدول، الأماكن، الميزانية'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!templateId&&!input){
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['campaign-templates:'+tenantId]);
        let rows=(await c.query('select id,template,version from campaign_templates where tenant_id=$1 order by created_at,(template->>$$name$$) desc,id limit 50',[tenantId])).rows;
        if(!rows.length){for(const s of['CBO','ABO'])await c.query('insert into campaign_templates(id,tenant_id,template)values($1,$2,$3)',[id('cpt'),tenantId,JSON.stringify(defaultTemplate(s))]);rows=(await c.query('select id,template,version from campaign_templates where tenant_id=$1 order by created_at,(template->>$$name$$) desc,id limit 50',[tenantId])).rows;}
        return{items:rows.map(templateManifest),limit:50,localOnly:true};}
      const row=templateId?(await c.query('select * from campaign_templates where id=$1 and tenant_id=$2 for update',[templateId,tenantId])).rows[0]:null;
      if(templateId&&!row)return{error:404,message:'قالب غير موجود'};
      if(!input)return{item:templateManifest(row)};
      if((row?.version||0)!==input.expectedVersion)return{error:409,message:'القالب اتغير. أعد تحميله قبل الحفظ'};
      if(input.action==='delete'){if(!row)return{error:400,message:'مفيش قالب للمسح'};await c.query('delete from campaign_templates where id=$1 and tenant_id=$2',[templateId,tenantId]);return{deleted:true};}
      if(!row&&Number((await c.query('select count(*)::int n from campaign_templates where tenant_id=$1',[tenantId])).rows[0].n)>=50)return{error:400,message:'وصلت للحد الأقصى: 50 قالب'};
      const bid=row?.id||id('cpt'),version=(row?.version||0)+1;
      if(row)await c.query('update campaign_templates set template=$2,version=version+1,updated_at=now() where id=$1',[bid,JSON.stringify(template)]);
      else await c.query('insert into campaign_templates(id,tenant_id,template)values($1,$2,$3)',[bid,tenantId,JSON.stringify(template)]);
      return{item:templateManifest({id:bid,template,version})};
    });
  }

  async budgetRules(user,tenantId,ruleId=null,input=null){
    const access=await this.access(user,tenantId,'automation');if(access.error)return access;
    if(ruleId&&!/^brl_[0-9a-f]{18}$/.test(ruleId))return{error:404,message:'قاعدة غير موجودة'};
    if(input&&(!['save','delete','move'].includes(input.action)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0))return{error:400,message:'إجراء أو نسخة غير صالحة'};
    const rule=input?.action==='save'?validateRule(input.rule):null;
    if(input?.action==='save'&&!rule)return{error:400,message:'راجع القاعدة: الاسم، المقياس، القيمة، والإجراء'};
    if(input?.action==='move'&&!(Number.isSafeInteger(input.position)&&input.position>=0&&input.position<=29))return{error:400,message:'ترتيب غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!ruleId&&!input){
        const rows=(await c.query('select id,rule,position,version from budget_rules where tenant_id=$1 order by position,created_at,id limit 30',[tenantId])).rows;
        return{items:rows.map(ruleManifest),limit:30,templates:RULE_TEMPLATES,localOnly:true};}
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['budget-rules:'+tenantId]);
      const row=ruleId?(await c.query('select * from budget_rules where id=$1 and tenant_id=$2 for update',[ruleId,tenantId])).rows[0]:null;
      if(ruleId&&!row)return{error:404,message:'قاعدة غير موجودة'};
      if(!input)return{item:ruleManifest(row)};
      if((row?.version||0)!==input.expectedVersion)return{error:409,message:'القاعدة اتغيرت. أعد التحميل قبل الحفظ'};
      if(input.action==='delete'){if(!row)return{error:400,message:'مفيش قاعدة للمسح'};await c.query('delete from budget_rules where id=$1 and tenant_id=$2',[ruleId,tenantId]);return{deleted:true};}
      if(input.action==='move'){if(!row)return{error:400,message:'مفيش قاعدة للنقل'};
        const ids=(await c.query('select id from budget_rules where tenant_id=$1 order by position,created_at,id',[tenantId])).rows.map(r=>r.id).filter(i=>i!==ruleId);ids.splice(Math.min(input.position,ids.length),0,ruleId);
        for(let i=0;i<ids.length;i++)await c.query('update budget_rules set position=$3,version=version+(case when position<>$3 then 1 else 0 end),updated_at=now() where id=$1 and tenant_id=$2',[ids[i],tenantId,i]);
        return{moved:true,order:ids};}
      if(!row&&Number((await c.query('select count(*)::int n from budget_rules where tenant_id=$1',[tenantId])).rows[0].n)>=30)return{error:400,message:'وصلت للحد الأقصى: 30 قاعدة'};
      const bid=row?.id||id('brl'),version=(row?.version||0)+1;
      if(row)await c.query('update budget_rules set rule=$2,version=version+1,updated_at=now() where id=$1',[bid,JSON.stringify(rule)]);
      else{const pos=Number((await c.query('select coalesce(max(position)+1,0)::int n from budget_rules where tenant_id=$1',[tenantId])).rows[0].n);await c.query('insert into budget_rules(id,tenant_id,rule,position)values($1,$2,$3,$4)',[bid,tenantId,JSON.stringify(rule),pos]);}
      return{item:ruleManifest({id:bid,rule,version,position:row?.position??0})};
    });
  }

  async budgetRulesSimulate(user,tenantId,input){
    const access=await this.access(user,tenantId,'automation');if(access.error)return access;
    if(!input||!Array.isArray(input.stats)||input.stats.length<1||input.stats.length>200||Object.keys(input).some(k=>k!=='stats'))return{error:400,message:'ابعت من 1 لـ 200 حملة في stats'};
    const okStat=s=>s&&typeof s==='object'&&typeof s.campaign==='string'&&s.campaign.length>=1&&s.campaign.length<=160&&['spend','results','costPerResult','roas','ctr','frequency','dailyBudget'].every(k=>s[k]===undefined||s[k]===null||(Number.isFinite(Number(s[k]))&&Math.abs(Number(s[k]))<1e9))&&(s.window===undefined||['today','last3d','last7d','lifetime'].includes(s.window));
    if(!input.stats.every(okStat))return{error:400,message:'أرقام الحملات مش صالحة'};
    const rules=await withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query('select id,rule from budget_rules where tenant_id=$1 order by position,created_at,id limit 30',[tenantId])).rows);
    return simulateRules(rules,input.stats);
  }

  async automationPrefs(user,tenantId,input=null){
    const access=await this.access(user,tenantId,'automation');if(access.error)return access;
    if(input&&(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0||Object.keys(input).some(k=>!['expectedVersion','prefs'].includes(k))))return{error:400,message:'نسخة غير صالحة'};
    const prefs=input?validatePrefs(input.prefs):null;if(input&&!prefs)return{error:400,message:'راجع الإعدادات: المبلغ، وقت التقرير، الحسابات'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const row=(await c.query('select prefs,version from automation_prefs where tenant_id=$1'+(input?' for update':''),[tenantId])).rows[0];
      if(!input)return{prefs:row?.prefs||defaultPrefs(),version:row?.version||0,localOnly:true,telegramConnected:false};
      if((row?.version||0)!==input.expectedVersion)return{error:409,message:'الإعدادات اتغيرت. أعد التحميل'};
      if(row)await c.query('update automation_prefs set prefs=$2,version=version+1,updated_at=now() where tenant_id=$1',[tenantId,JSON.stringify(prefs)]);
      else await c.query('insert into automation_prefs(tenant_id,prefs)values($1,$2)',[tenantId,JSON.stringify(prefs)]);
      return{prefs,version:(row?.version||0)+1,localOnly:true,telegramConnected:false,externalSend:false};
    });
  }

  async studioImage(user,tenantId,briefId,input=null){
    const a=await this.access(user,tenantId,'ads');if(a.error)return a;
    if(!/^stb_[0-9a-f]{18}$/.test(briefId))return{error:404,message:'موجز غير موجود'};
    if(input&&(!['replace','remove'].includes(input.action)||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<1||Object.keys(input).some(k=>!['action','expectedVersion','base64'].includes(k))))return{error:400,message:'بيانات صورة غير صالحة'};
    // Cheap scoped existence/version check before any native decoder work. Commitment rechecks under lock.
    if(input){const preflight=await withCtx(this.app,this.tc(user,tenantId),async c=>{const row=(await c.query('select version from studio_briefs where id=$1 and tenant_id=$2',[briefId,tenantId])).rows[0];return!row?{error:404,message:'موجز غير موجود'}:row.version!==input.expectedVersion?{error:409,message:'الموجز اتغير. أعد فتحه قبل تغيير الصورة'}:null;});if(preflight)return preflight;}
    const image=input?.action==='replace'?await normalizeStudioPng(input.base64):null;if(image?.error)return image;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(input)await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['studio-images:'+tenantId]);
      const row=(await c.query('select image_png,image_meta,version from studio_briefs where id=$1 and tenant_id=$2'+(input?' for update':''),[briefId,tenantId])).rows[0];if(!row)return{error:404,message:'موجز غير موجود'};
      if(!input)return{image:row.image_meta?{...row.image_meta,base64:row.image_png.toString('base64')}:null,version:row.version,localOnly:true,providerCalls:false};
      if(row.version!==input.expectedVersion)return{error:409,message:'الموجز اتغير. أعد فتحه قبل تغيير الصورة'};
      if(image){const total=(await c.query('select coalesce(sum(octet_length(image_png)),0)::bigint n from studio_briefs where tenant_id=$1 and id<>$2',[tenantId,briefId])).rows[0].n;if(Number(total)+image.data.length>20971520)return{error:409,message:'صور الاستوديو وصلت20ميجابايت. أزل صورة قديمة أولًا'};}
      const meta=image?{width:image.width,height:image.height,bytes:image.data.length,sha256:image.sha256,mime:'image/png',source:'merchant-uploaded-local-not-generated'}:null;
      await c.query("update studio_briefs set image_png=$3,image_meta=$4,outputs='{}',approved_stages='[]',version=version+1,updated_at=now() where id=$1 and tenant_id=$2",[briefId,tenantId,image?.data||null,meta?JSON.stringify(meta):null]);return{version:row.version+1,image:meta,localOnly:true,providerCalls:false,externalSend:false,creditsCharged:0};
    });
  }

  async studioCampaignSeed(user,tenantId,briefId,version){
    const a=await this.access(user,tenantId,'ads');if(a.error)return a;
    if(!/^stb_[0-9a-f]{18}$/.test(briefId)||!Number.isSafeInteger(version)||version<1)return{error:400,message:'مرجع الموجز أو نسخته غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const row=(await c.query('select brief,outputs,approved_stages,version from studio_briefs where id=$1 and tenant_id=$2',[briefId,tenantId])).rows[0];
      if(!row)return{error:404,message:'موجز غير موجود'};
      if(row.version!==version)return{error:409,message:'الموجز اتغير. أعد فتحه وراجع نسخته الحالية'};
      if(!row.approved_stages.includes('copy')||!row.outputs.copy)return{error:409,message:'اعتمد النص المحفوظ أولًا'};
      if(row.outputs.copy.length>5000)return{error:400,message:'نص الإعلان أطول من5000حرف. اختصره واحفظه واعتمده في الاستوديو أولًا'};
      return{seed:{title:row.brief.title,audience:row.brief.audience,headline:row.brief.title,body:row.outputs.copy,source:{briefId,version:row.version,kind:'merchant-approved-local-text-snapshot'}},localOnly:true,providerCalls:false,externalSend:false,creditsCharged:0};
    });
  }

  async studioBriefs(user,tenantId){
    const a=await this.access(user,tenantId,'ads');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>({briefs:(await c.query('select id,brief,version,approved_stages as "approvedStages",updated_at as "updatedAt" from studio_briefs where tenant_id=$1 order by updated_at desc,id desc limit 50',[tenantId])).rows,localOnly:true,providerCalls:false}));
  }
  async studioBrief(user,tenantId,briefId=null,input=null){
    const a=await this.access(user,tenantId,'ads');if(a.error)return a;
    if(briefId&&!/^stb_[0-9a-f]{18}$/.test(briefId))return{error:404,message:'موجز غير موجود'};
    if(input&&(!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0||!['save','template','edit','approve'].includes(input.action)))return{error:400,message:'إجراء أو إصدار غير صالح'};
    if(input?.action==='save'&&!validateBrief(input.brief))return{error:400,message:'اسم ووصف المنتج مطلوبان ضمن الحدود'};
    if(input&&input.action!=='save'&&!STUDIO_STAGES.includes(input.stage))return{error:400,message:'مرحلة غير صالحة'};
    if(input?.action==='edit'&&(typeof input.text!=='string'||!input.text.trim()||input.text.length>8000||input.text.includes('\0')))return{error:400,message:'نص المرحلة مطلوب حتى8000حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      let row=briefId?(await c.query('select * from studio_briefs where id=$1 and tenant_id=$2 for update',[briefId,tenantId])).rows[0]:null;
      if(briefId&&!row)return{error:404,message:'موجز غير موجود'};
      if(!input)return row?{item:{id:row.id,brief:row.brief,outputs:row.outputs,approvedStages:row.approved_stages,version:row.version},localOnly:true,providerCalls:false}:{error:404,message:'موجز غير موجود'};
      if((row?.version||0)!==input.expectedVersion)return{error:409,message:'الموجز اتغير. أعد تحميله قبل الحفظ.'};
      if(!row&&input.action!=='save')return{error:400,message:'احفظ الموجز أولًا'};
      const bid=row?.id||id('stb'),brief=input.action==='save'?validateBrief(input.brief):row.brief;let outputs={...(row?.outputs||{})},approved=[...(row?.approved_stages||[])];
      if(input.action==='save'){outputs={};approved=[];}
      else{
        const index=STUDIO_STAGES.indexOf(input.stage);
        if(index>0&&!approved.includes(STUDIO_STAGES[index-1]))return{error:409,message:'راجع واعتمد المرحلة السابقة أولًا'};
        if(input.action==='approve'){if(!outputs[input.stage])return{error:409,message:'اكتب أو حضّر نص المرحلة أولًا'};if(!approved.includes(input.stage))approved.push(input.stage);}
        else{outputs[input.stage]=input.action==='edit'?input.text.trim():stageTemplate(input.stage,brief,outputs);if(outputs[input.stage].length>8000)return{error:400,message:'القالب أطول من8000حرف. اختصر النص المعتمد السابق أولًا.'};for(const stage of STUDIO_STAGES.slice(index+1))delete outputs[stage];approved=approved.filter(stage=>STUDIO_STAGES.indexOf(stage)<index);}
      }
      if(row)await c.query('update studio_briefs set brief=$3,outputs=$4,approved_stages=$5,version=version+1,updated_at=now() where id=$1 and tenant_id=$2',[bid,tenantId,JSON.stringify(brief),JSON.stringify(outputs),JSON.stringify(approved)]);
      else await c.query('insert into studio_briefs(id,tenant_id,brief) values($1,$2,$3)',[bid,tenantId,JSON.stringify(brief)]);
      return{item:{id:bid,brief,outputs,approvedStages:approved,version:(row?.version||0)+1},localOnly:true,providerCalls:false,creditsCharged:0,externalSend:false};
    });
  }

  async generateCaption(user, tenantId, { productTitle, price, idempotencyKey }) {
    const a = await this.access(user, tenantId, 'assistant');
    if (a.error) return a;
    if (!productTitle) return { error: 400, message: 'اسم المنتج مطلوب' };
    const payloadHash = cryptoHash(JSON.stringify({ productTitle, price }));
    const charge = await this.deduct(user, tenantId, { actionKey: 'caption', idempotencyKey, payloadHash, operation: { kind: 'caption' } });
    if (charge.error) return charge;
    if (charge.duplicate) {
      // إعادة تشغيل: استرجاع النتيجة المعمّرة إن وُجدت — لا «نجاح بلا خصم» ولا توليد مضاعف
      const op = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        (await c.query('select status, result from operations where tenant_id=$1 and idempotency_key=$2', [tenantId, idempotencyKey])).rows[0]);
      if (op && op.status === 'completed' && op.result)
        return { caption: op.result.caption, balance: charge.balance, replayed: true };
      if (op && op.status === 'charged')
        return { error: 409, message: 'عملية سابقة بنفس المفتاح لم تكتمل (انقطاع محتمل) — تُسوّى يدويًا قبل إعادة المحاولة' };
      return { balance: charge.balance, duplicate: true, note: 'نفس مفتاح العملية ونفس المحتوى — لا خصم مضاعف ولا توليد جديد' };
    }
    try {
      // تعليمة التاجر (جولة 141): سياق النبرة من tenant_prompts يمر لكل توليد محتوى —
      // نفس طبقة «تعليمات التاجر» في الموجّه الطبقي، بلا تجاوز لثوابت السلامة
      const promptRow = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        ({p:await this._merchantContextInstruction(c,tenantId,'content')}));
      const provider = getAiProvider();
      const caption = await provider.generateCaption({ productTitle, price, instruction: promptRow ? promptRow.p : '' });
      // إكمال محروس: النتيجة تُحفظ وتُسلَّم فقط إن كانت العملية ما زالت بانتظارها (status='charged').
      // إن سوّاها المطابق بالاسترداد أثناء التوليد تُهمل النتيجة — لا محتوى مُسلَّم بعد استرداد الخصم.
      // الإكمال عبر دالة محروسة الاتجاه (charged فقط): تحديث ذري واحد يتسلسل مع قفل الاسترداد —
      // إن سوّاها المطابق أولًا لا يطابق التحديث صفًا فتُهمل النتيجة.
      const done = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        (await c.query('select complete_operation($1,$2,$3) as ok',
          [tenantId, idempotencyKey, JSON.stringify({ caption })])).rows[0].ok);
      if (!done)
        return { error: 409, message: 'سُوّيت العملية بالاسترداد أثناء التوليد — أُهملت النتيجة المتأخرة ولم يُسلَّم محتوى بلا خصم' };
      return { caption, balance: charge.balance };
    } catch (e) {
      try {
        const back = await this.refund(tenantId, { idempotencyKey: refundKey(idempotencyKey), refundOf: idempotencyKey }, null, user ? { userId: user.id, tenantSig: user.sigTenant === tenantId ? user.tenantSig : null, sessionHash: user._sessionHash || null } : null);
        if (!back.error) return { error: 502, message: 'فشل مزود التوليد — استُرد الخصم كاملًا', refunded: true };
        await withCtx(this.app, this.tc(user, tenantId), (c) =>
          c.query('select suspend_operation($1,$2)', [tenantId, idempotencyKey]));
        return { error: 500, message: 'فشل المزود وفشل الاسترداد — الخصم معلق ويحتاج تدخلًا يدويًا', refunded: false, suspended: true };
      } catch (e2) {
        await withCtx(this.app, this.tc(user, tenantId), (c) =>
          c.query('select suspend_operation($1,$2)', [tenantId, idempotencyKey])).catch(() => {});
        return { error: 500, message: 'فشل المزود وفشل الاسترداد — الخصم معلق ويحتاج تدخلًا يدويًا', refunded: false, suspended: true };
      }
    }
  }

  // --- صندوق الوارد: أحداث واردة محاكاة موسومة صراحة، بلا أي إرسال صادر للعملاء ---
  // عدم التكرار على (tenant_id, external_event_id): تسليم الحدث نفسه مرتين لا يكرر الرسالة.
  async simulateInbound(user, tenantId, { customerName, channel = 'simulated-messenger', body, eventId, conversationId }) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    if (!body || !eventId) return { error: 400, message: 'نص الرسالة ومعرّف الحدث مطلوبان' };
    if (!['simulated-messenger', 'simulated-whatsapp'].includes(channel)) return { error: 400, message: 'قناة غير معروفة — القنوات الحقيقية عبر /api/channels/:id/inbound' };
    const out = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
      this._recordInbound(c, tenantId, { channel, customerName, body, eventId, conversationId }));
    return out.error ? out : { simulated: true, ...out };
  }

  // باب محلي موسوم لقنوات المحاكاة (105/106): رسائل متسوق تركيبية تدخل بجلسة
  // التاجر فقط — القناة التركيبية لا تقبل نشرًا خارجيًا بمفتاح أصلًا، والقناة
  // الحقيقية لا تقبل هذا الباب. ما بعد الباب مسار الوبهوك حرفيًا (نفس الدوال
  // ونفس البوابات)، والنتيجة موسومة simulated/mock صراحة.
  async simulateChannelInbound(user, tenantId, channelId, payload = {}) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    if (typeof channelId !== 'string' || !channelId.trim()) return { error: 400, message: 'معرّف القناة مطلوب' };
    const ch = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
      (await c.query('select id, kind, status from tenant_channels where id = $1', [channelId.trim()])).rows[0]);
    if (!ch || ch.status !== 'active') return { error: 404, message: 'قناة غير موجودة' };
    if (ch.kind !== 'local-simulation')
      return { error: 400, message: 'هذا الباب لقنوات المحاكاة الموسومة فقط — القنوات الحقيقية عبر نقطة ويبهوكها بمفتاحها' };
    const out = await this.channelInboundInternal(tenantId, ch.id, payload);
    return out.error ? out : { ...out, simulated: true, mock: true };
  }

  // --- التعليقات (قسم comments): وارد موسوم بالمحاكاة + مسودات ردود ببوابة بشرية ---
  async commentPostProducts(user,tenantId,body=null){
    const a=await this.access(user,tenantId,'comments');if(a.error)return a;
    if(body!==null&&(!body||!['simulated-facebook','simulated-instagram'].includes(body.channel)||typeof body.postRef!=='string'||!body.postRef.trim()||body.postRef.length>200||body.postRef.includes('\0')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||typeof body.active!=='boolean'))return{error:400,message:'بيانات الربط التجريبي غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-post-products:'+tenantId]);
      if(body!==null){
        const old=(await c.query('select version,product_id from local_comment_post_products where tenant_id=$1 and channel=$2 and post_ref=$3',[tenantId,body.channel,body.postRef])).rows[0];
        if((old?.version||0)!==body.expectedVersion)return{error:409,message:'ربط المنشور اتغير. أعد التحميل قبل الحفظ.'};
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
        const product=!body.active&&old?{id:old.product_id}:await this._commentProduct(c,tenantId,body.productId);if(!product||product.error)return product||{error:400,message:'اختَر سلعة متاحة'};
        await c.query(`insert into local_comment_post_products(tenant_id,channel,post_ref,product_id,active)values($1,$2,$3,$4,$5) on conflict(tenant_id,channel,post_ref)do update set product_id=excluded.product_id,active=excluded.active,version=local_comment_post_products.version+1,updated_at=now()`,[tenantId,body.channel,body.postRef,product.id,body.active]);
      }
      const rows=(await c.query('select channel,post_ref as "postRef",product_id as "productId",version,active from local_comment_post_products where tenant_id=$1 order by updated_at desc limit 101',[tenantId])).rows;
      return{mappings:rows.slice(0,100),truncated:rows.length>100,simulated:true,providerPostBound:false};
    });
  }
  async _commentContext(c,tenantId,{productId=null,postRef=null,channel}){
    if(postRef!==null&&(typeof postRef!=='string'||!postRef||postRef.length>200||postRef.includes('\0')))return{error:400,message:'مرجع منشور غير صالح'};
    if(postRef!==null){
      const map=(await c.query('select product_id,version,active from local_comment_post_products where tenant_id=$1 and channel=$2 and post_ref=$3 for share',[tenantId,channel,postRef])).rows[0];
      if(map){
        if(productId)return{error:400,message:'اختَر ربط المنشور المحفوظ أو سياق المنتج اليدوي، لا الاثنين.'};
        if(!map.active)return null;
        const product=await this._commentProduct(c,tenantId,map.product_id);if(product?.error)return product;
        return{...product,source:'merchant-saved-local-post-map',localPostMapping:{channel,postRef,version:map.version},providerPostBound:false};
      }
    }
    return this._commentProduct(c,tenantId,productId);
  }
  async commentProducts(user,tenantId){
    const a=await this.access(user,tenantId,'comments');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const rows=(await c.query("select id,title,price::float8 as price from products where tenant_id=$1 and status='active' and kind='goods' and stock>0 order by created_at desc limit 101",[tenantId])).rows;return{products:rows.slice(0,100),truncated:rows.length>100,simulated:true};});
  }
  async _commentProduct(c,tenantId,productId){
    if(productId===undefined||productId===null||productId==='')return null;
    if(typeof productId!=='string'||productId.length>100||!/^prd_[a-f0-9]+$/.test(productId))return{error:400,message:'سياق منتج غير صالح'};
    const row=(await c.query("select id,title,price::float8 as price,kind from products where tenant_id=$1 and id=$2 and status='active' and kind='goods' and stock>0 for share",[tenantId,productId])).rows[0];
    return row?{...row,source:'merchant-selected-local-test',providerPostBound:false}:{error:404,message:'منتج سلعي متاح غير موجود. اختَر منتجًا حاليًا من جديد.'};
  }
  async commentWorkflow(user,tenantId,body=null,preview=null){
    const a=await this.access(user,tenantId,'comments');if(a.error)return a;
    if(body!==null){const err=validateCommentConfig(body);if(err)return {error:400,message:err};}
    if(preview!==null&&(!preview||typeof preview.body!=='string'||preview.body.length>2000||typeof preview.commenterName!=='string'||preview.commenterName.length>120||!['simulated-facebook','simulated-instagram'].includes(preview.channel)||typeof preview.isTopLevel!=='boolean'||!Number.isInteger(preview.variant)||preview.variant<0))return {error:400,message:'بيانات المعاينة غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-workflow:'+tenantId]);
      let row=(await c.query('select enabled,rules,version from tenant_comment_workflow where tenant_id=$1',[tenantId])).rows[0]||{enabled:false,rules:[],version:0};
      if(body!==null){
        if(row.version!==body.expectedVersion)return {error:409,message:'الإعدادات اتغيرت في شاشة تانية. حمّلها تاني قبل الحفظ.'};
        row=(await c.query(`insert into tenant_comment_workflow(tenant_id,enabled,rules,version)values($1,$2,$3,1) on conflict(tenant_id)do update set enabled=excluded.enabled,rules=excluded.rules,version=tenant_comment_workflow.version+1,updated_at=now() returning enabled,rules,version`,[tenantId,body.enabled,JSON.stringify(body.rules)])).rows[0];
      }
      if(preview!==null){await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-post-products:'+tenantId]);await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);const productContext=await this._commentContext(c,tenantId,preview);if(productContext?.error)return productContext;return {preview:commentPreview(row,{...preview,productContext},preview.variant),version:row.version,simulated:true};}
      return {...row,simulated:true,externalSend:false};
    });
  }

  async listComments(user, tenantId) {
    const a = await this.access(user, tenantId, 'comments');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // نقرأ 51 لنعرف بوجود أقدم من المعروض — الإفصاح للواجهة بدل ادعاء اكتمال القائمة
      const r = await c.query(
        `select pc.id, pc.channel, pc.post_ref as "postRef", pc.commenter_name as "commenterName",
                pc.body, pc.status, pc.created_at as "createdAt",
                case when pc.notification_rehearsal is null then null else jsonb_build_object('state','offline-comment-notification-rehearsal','providerVerified',false) end as "notificationRehearsal",
                coalesce((select json_agg(json_build_object('id', cr.id, 'body', cr.body, 'status', cr.status,
                  'createdAt', cr.created_at, 'postedAt', cr.posted_at, 'auto', cr.auto, 'replyKind',cr.reply_kind,'availableAt',cr.available_at,'sourceRule',cr.source_rule,'productContext',cr.product_context,'superseded',cr.superseded) order by cr.superseded,cr.created_at)
                 from comment_replies cr where cr.comment_id = pc.id and cr.tenant_id = pc.tenant_id), '[]') as replies
         from post_comments pc where pc.tenant_id = $1 order by pc.created_at desc limit 51`, [tenantId]);
      return { comments: r.rows.slice(0, 50), truncated: r.rows.length > 50 };
    });
  }

  async simulateComment(user, tenantId, { postRef, commenterName, body, eventId, channel = 'simulated-facebook', isTopLevel=true,productId=null },notificationRehearsal=null) {
    const a = await this.access(user, tenantId, 'comments');
    if (a.error) return a;
    if(typeof isTopLevel!=='boolean'||[postRef,commenterName,body,eventId].some(v=>typeof v!=='string'||v.includes('\0'))||eventId.length>200)return {error:400,message:'بيانات التعليق غير صالحة'};
    if (!['simulated-facebook', 'simulated-instagram'].includes(channel)) return { error: 400, message: 'قناة غير معروفة — لا قنوات حقيقية بعد' };
    if (!postRef || !commenterName || !body || !eventId) return { error: 400, message: 'المنشور والمعلّق والنص ومعرّف الحدث مطلوبة' };
    if (String(body).length > 2000 || String(commenterName).length > 120 || String(postRef).length > 200)
      return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    try {
      const out = await withCtx(this.app, this.tc(user, tenantId), async (c) => {
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-post-products:'+tenantId]);
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
        if(notificationRehearsal){const old=(await c.query('select id,notification_rehearsal from post_comments where tenant_id=$1 and external_event_id=$2',[tenantId,eventId])).rows[0];if(old)return old.notification_rehearsal?.fingerprint===notificationRehearsal.fingerprint?{commentId:old.id,duplicate:true,simulated:true,externalSend:false}:{error:409,message:'comment-notification-replay-conflict'};}
        const productContext=await this._commentContext(c,tenantId,{productId,postRef,channel});if(productContext?.error)return productContext;
        const r = await c.query(
          `insert into post_comments (id, tenant_id, channel, post_ref, commenter_name, body, external_event_id,is_top_level,notification_rehearsal)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [id('cmt'), tenantId, channel, String(postRef), String(commenterName), String(body), String(eventId),isTopLevel,notificationRehearsal?JSON.stringify(notificationRehearsal):null]);
        const commentId = r.rows[0].id;
        const workflow=(await c.query('select enabled,rules from tenant_comment_workflow where tenant_id=$1',[tenantId])).rows[0];
        if(workflow){
          const result=commentPreview(workflow,{body,commenterName,channel,isTopLevel,productContext},parseInt(cryptoHash(eventId).slice(0,6),16));
          let autoDrafts=0;
          if(result.matched)for(const[kind,text]of [['public',result.publicReply],['private',result.privateMessage]]){
            if(!text)continue;
            await c.query(`insert into comment_replies(id,tenant_id,comment_id,body,created_by,auto,reply_kind,available_at,source_rule,product_context)values($1,$2,$3,$4,$5,true,$6,now()+($7::int*interval '1 second'),$8,$9)`,[id('crp'),tenantId,commentId,text,user.id,kind,result.delaySeconds,result.ruleId,result.productContext?JSON.stringify(result.productContext):null]);autoDrafts++;
          }
          return {commentId,autoDrafts,matchedRule:result.ruleId||null,simulated:true,externalSend:false};
        }
        // أتمتة مسودات الردود (077): قواعد scope=comments المفعّلة تُنشئ مسودة فقط — لا نشر آلي أبدًا.
        // التنفيذ يفحص صلاحية منشئ القاعدة الحالية على قسم comments لحظة الإطلاق؛ فقدانها يوقف
        // إطلاق القاعدة بلا تسجيل إطلاق (لا تصعيد صلاحية عبر مسار خلفي).
        const rules = await c.query(
          `select id, match_text, reply_template, created_by from automation_rules where enabled = true and scope = 'comments'`, []);
        let autoDrafts = 0;
        for (const rule of rules.rows) {
          if (!rule.created_by || !rule.match_text || !String(body).includes(rule.match_text)) continue;
          const cm = await c.query('select role, sections from memberships where tenant_id = $1 and user_id = $2', [tenantId, rule.created_by]);
          const creator = cm.rows[0];
          if (!creator || (creator.role !== 'owner' && !creator.sections.includes('comments'))) continue;
          const fire = await c.query(
            'insert into comment_automation_fires (tenant_id, rule_id, comment_id) values ($1,$2,$3) on conflict do nothing returning rule_id',
            [tenantId, rule.id, commentId]);
          if (!fire.rowCount) continue;
          await c.query(
            `insert into comment_replies (id, tenant_id, comment_id, body, created_by, auto) values ($1,$2,$3,$4,$5,true)`,
            [id('crp'), tenantId, commentId, rule.reply_template, rule.created_by]);
          autoDrafts++;
        }
        return { commentId, autoDrafts };
      });
      return { simulated: true, ...out };
    } catch (e) {
      if (e.code === '23505') return { error: 409, message: 'الحدث مسجل مسبقًا' };
      throw e;
    }
  }

  async regenerateCommentDrafts(user,tenantId,commentId){
    const a=await this.access(user,tenantId,'comments');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-workflow:'+tenantId]);
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-post-products:'+tenantId]);
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
      const cm=(await c.query('select * from post_comments where tenant_id=$1 and id=$2 for update',[tenantId,commentId])).rows[0];
      if(!cm)return{error:404,message:'التعليق غير موجود'};
      if(cm.status!=='open'||(await c.query("select 1 from comment_replies where tenant_id=$1 and comment_id=$2 and status='posted'",[tenantId,commentId])).rowCount)return{error:409,message:'يوجد اعتماد محلي سابق. لا نكرر تجهيز الرد تلقائيًا.'};
      const workflow=(await c.query('select enabled,rules,version from tenant_comment_workflow where tenant_id=$1',[tenantId])).rows[0];if(!workflow)return{error:409,message:'احفظ قواعد التعليقات أولًا'};
      const prior=(await c.query('select product_context from comment_replies where tenant_id=$1 and comment_id=$2 and not superseded order by created_at desc limit 1',[tenantId,commentId])).rows[0]?.product_context;
      const manualProduct=prior?.source==='merchant-selected-local-test'?prior.id:null;
      const productContext=await this._commentContext(c,tenantId,{postRef:cm.post_ref,channel:cm.channel,productId:manualProduct});if(productContext?.error)return productContext;
      const result=commentPreview(workflow,{body:cm.body,commenterName:cm.commenter_name,channel:cm.channel,isTopLevel:cm.is_top_level,productContext},parseInt(cryptoHash(cm.external_event_id).slice(0,6),16));
      if(!result.matched)return{error:409,message:'لا يوجد رد حالي صالح. راجع القواعد والربط قبل إعادة التجهيز.'};
      const generation=createHash('sha256').update(JSON.stringify([workflow.version,result.ruleId,result.publicReply,result.privateMessage,result.productContext,result.delaySeconds])).digest('hex');
      const existing=(await c.query('select superseded from comment_replies where tenant_id=$1 and comment_id=$2 and generation_key=$3',[tenantId,commentId,generation])).rows;if(existing.length)return existing.some(x=>!x.superseded)?{regenerated:false,duplicate:true,externalSend:false}:{error:409,message:'هذه النسخة محفوظة كمسودة متجاوزة. راجع القاعدة أو جهّز ردًا يدويًا بدل تكرارها.'};
      await c.query("update comment_replies set superseded=true where tenant_id=$1 and comment_id=$2 and status='draft'",[tenantId,commentId]);
      let drafts=0;for(const[kind,text]of [['public',result.publicReply],['private',result.privateMessage]]){if(!text)continue;await c.query(`insert into comment_replies(id,tenant_id,comment_id,body,created_by,auto,reply_kind,available_at,source_rule,product_context,generation_key)values($1,$2,$3,$4,$5,true,$6,now()+($7::int*interval '1 second'),$8,$9,$10)`,[id('crp'),tenantId,commentId,text,user.id,kind,result.delaySeconds,result.ruleId,result.productContext?JSON.stringify(result.productContext):null,generation]);drafts++;}
      return{regenerated:true,drafts,externalSend:false,simulated:true};
    });
  }
  async draftCommentReply(user, tenantId, commentId, { body,replyKind='public' }) {
    const a = await this.access(user, tenantId, 'comments');
    if (a.error) return a;
    if(typeof body!=='string'||body.includes('\0')||!['public','private'].includes(replyKind))return {error:400,message:'نص أو نوع الرد غير صالح'};
    if (!body || !body.trim()) return { error: 400, message: 'نص الرد مطلوب' };
    if (String(body).length > 2000) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const cm = await c.query('select id from post_comments where id = $1 and tenant_id = $2', [commentId, tenantId]);
      if (!cm.rows[0]) return { error: 404, message: 'التعليق غير موجود' };
      const r = await c.query(
        `insert into comment_replies (id, tenant_id, comment_id, body, created_by,reply_kind) values ($1,$2,$3,$4,$5,$6) returning id, status, created_at as "createdAt"`,
        [id('crp'), tenantId, commentId, String(body).trim(), user.id,replyKind]);
      return { reply: r.rows[0] };
    });
  }

  // بوابة بشرية صريحة: اعتماد المستخدم يعلّم المسودة منشورة محليًا (محاكاة) — لا إرسال خارجي.
  async postCommentReply(user, tenantId, commentId, replyId) {
    const a = await this.access(user, tenantId, 'comments');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['comment-post-products:'+tenantId]);
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['catalog:'+tenantId]);
      await c.query('select id from post_comments where tenant_id=$1 and id=$2 for update',[tenantId,commentId]);
      const draft=(await c.query('select product_context,superseded from comment_replies where id=$1 and comment_id=$2 and tenant_id=$3 for update',[replyId,commentId,tenantId])).rows[0];
      if(draft?.superseded)return{error:409,message:'مسودة متجاوزة. استخدم المسودة الجديدة.'};
      if(draft?.product_context?.localPostMapping){const m=draft.product_context.localPostMapping,now=(await c.query('select product_id,version,active from local_comment_post_products where tenant_id=$1 and channel=$2 and post_ref=$3 for share',[tenantId,m.channel,m.postRef])).rows[0];if(!now||!now.active||now.version!==m.version||now.product_id!==draft.product_context.id)return{error:409,message:'ربط المنشور اتغير. جهّز مسودة جديدة من التعليق.'};}
      if(draft?.product_context){const current=await this._commentProduct(c,tenantId,draft.product_context.id);if(current?.error||!current||current.id!==draft.product_context.id||current.title!==draft.product_context.title||current.price!==draft.product_context.price||current.kind!==draft.product_context.kind)return{error:409,message:'بيانات المنتج اتغيرت. هذه مسودة قديمة، جهّز ردًا جديدًا قبل الاعتماد.'};}
      const r = await c.query(
        `update comment_replies set status = 'posted', posted_at = now()
         where id = $1 and comment_id = $2 and tenant_id = $3 and status = 'draft' and not superseded and available_at<=clock_timestamp() returning id,reply_kind`,
        [replyId, commentId, tenantId]);
      if (!r.rows[0]) return { error: 404, message: 'مسودة غير موجودة أو سبق نشرها' };
      if(r.rows[0].reply_kind==='public')await c.query(`update post_comments set status = 'resolved' where id = $1 and tenant_id = $2`, [commentId, tenantId]);
      return { posted: true, simulated: true };
    });
  }

  // نواة تسجيل رسالة واردة: تُستخدم من المحاكاة ومن قنوات الويبهوك الحقيقية.
  // تفترض أن الاستدعاء داخل withCtx بسياق مستأجر موقّع.
  // الاقتراح يُحسب قبل الإدراج ويُكتب في صف الرسالة نفسه — لا UPDATE لاحق،
  // فتبقى سياسات القناة إدراجًا/قراءة فقط (037: لا تعديل ولا حذف بسياق قناة).
  async _recordInbound(c, tenantId, { channel, channelId = null, customerName, body, eventId, conversationId, externalParticipant = null, externalSender = null, systemOrigin = false }) {
    // فحص إعادة التسليم أولًا: الحدث المسجل يعيد محادثته الأصلية الثابتة، بلا إنشاء أي صف
    const seen = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
    if (seen.rows[0]) return { conversationId: seen.rows[0].conversation_id, duplicate: true };
    await c.query('savepoint inbound_msg');
    let convId = conversationId;
    if (convId) {
      // المحادثة يجب أن تكون لهذا المستأجر — فحص تحت RLS يرد 404 موحدًا (لا كشف وجود عبر خطأ FK)
      const own = await c.query('select 1 from conversations where id = $1', [convId]);
      if (!own.rowCount) return { error: 404, message: 'محادثة غير موجودة' };
    }
    if (!convId && externalParticipant && channelId) {
      // هوية المنصة الموقعة تثبّت المحادثة على المتسوّق نفسه حتى لو غيّر اسمه المعروض (048)
      const ex = await c.query('select id from conversations where channel_id = $1 and external_participant = $2', [channelId, externalParticipant]);
      if (ex.rows[0]) convId = ex.rows[0].id;
    }
    if (!convId) {
      if (!customerName) return { error: 400, message: 'اسم العميل مطلوب لمحادثة جديدة' };
      if (channelId) {
        // سقف إنشاء المحادثات لكل قناة (إساءة ويبهوك): افتراضي 100 محادثة جديدة/ساعة
        const cap = Number(process.env.CHANNEL_MAX_CONVS_PER_HOUR || 100);
        const recent = await c.query(
          'select count(*)::int n from conversations where channel_id = $1 and created_at > now() - interval \'1 hour\'', [channelId]);
        if (recent.rows[0].n >= cap) return { error: 429, message: 'تجاوزت القناة سقف المحادثات الجديدة للساعة — أعد المحاولة لاحقًا' };
      }
      // سباق رسالتين واردتين متزامنتين لمشارك جديد (048 فريد): الخاسر يتبنّى محادثة الفائز
      // بدل إجهاض المعاملة بـ500 يدفع المزوّد لعاصفة إعادة (تصليح سباق راجعته المراجعة 28)
      await c.query('savepoint inbound_conv');
      try {
        const conv = await c.query(
          'insert into conversations (id, tenant_id, channel, customer_name, channel_id, external_participant) values ($1,$2,$3,$4,$5,$6) returning id',
          [id('cnv'), tenantId, channel, customerName, channelId, externalParticipant]);
        convId = conv.rows[0].id;
      } catch (e) {
        if (e.code === '23505' && externalParticipant && channelId) {
          await c.query('rollback to savepoint inbound_conv');
          const won = await c.query('select id from conversations where channel_id = $1 and external_participant = $2', [channelId, externalParticipant]);
          if (!won.rows[0]) throw e;
          convId = won.rows[0].id;
        } else throw e;
      }
    }
    try {
      // محرك قواعد الأتمتة: مطابقة نصية على القواعد المفعّلة، الاقتراح قالب mock موسوم — لا إرسال.
      const rules = await c.query(`select id, match_text, reply_template from automation_rules where enabled = true and scope = 'inbox'`, []);
      const fired = [];
      let suggestion = null;
      for (const r of rules.rows) {
        if (!body.includes(r.match_text)) continue;
        fired.push(r.id);
        suggestion = r.reply_template
          .replaceAll('{message}', body)
          .replaceAll('{customer}', customerName || 'عميلنا');
      }
      const m = await c.query(
        `insert into inbox_messages (id, tenant_id, conversation_id, direction, body, external_event_id, suggestion, suggestion_mock, external_sender,message_origin)
         values ($1,$2,$3,'inbound',$4,$5,$6,$7,$8,$9) returning id, conversation_id as "conversationId", created_at as "createdAt"`,
        [id('msg'), tenantId, convId, body, eventId, suggestion, suggestion !== null, externalSender,systemOrigin?'system':'shopper']);
      for (const ruleId of fired)
        await c.query('insert into automation_fires (tenant_id, rule_id, message_id) values ($1,$2,$3) on conflict do nothing', [tenantId, ruleId, m.rows[0].id]);
      return { conversationId: convId, message: m.rows[0], automationFired: fired };
    } catch (e) {
      if (e.code === '23505') {
        // الإدراج الفاشل يجهض المعاملة — تراجع لنقطة الحفظ أولًا (أُنشئت حول الإدراج)،
        // ثم أعد محادثة الرسالة الأصلية المسجلة فعلًا — لا معرّف جديد عشوائي
        await c.query('rollback to savepoint inbound_msg');
        const orig = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
        return { conversationId: orig.rows[0]?.conversation_id || convId || null, duplicate: true };
      }
      if (e.code === '23503') return { error: 404, message: 'محادثة غير موجودة' }; // مرجعية مركبة رفضت ربطًا عابرًا للمستأجرين
      // سياسة 038 ترفض الحقن في محادثة قناة أخرى أو قناةها خالية (محاكاة/قديمة):
      // 404 موحد بلا كشف وجود — لا 500 يدفع المورّد لعواصف إعادة المحاولة (مراجعة 15)
      if (e.code === '42501') return { error: 404, message: 'محادثة غير موجودة' };
      throw e;
    }
  }

  // --- قنوات الويبهوك الواردة الحقيقية (migration 036) ---
  // إدارة القنوات بقسم settings؛ المفتاح يُعرض مرة واحدة عند الإنشاء ويُحفظ هاشه فقط.
  async createChannel(user, tenantId, { name, simulation = false }) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    if (!name || !String(name).trim()) return { error: 400, message: 'اسم القناة مطلوب' };
    if (typeof simulation !== 'boolean') return { error: 400, message: 'علم المحاكاة قيمة منطقية صريحة' };
    const key = 'whk_' + randomBytes(24).toString('hex');
    const cid = id('chn');
    // 105: local-simulation تركيبة محلية موسومة يختارها التاجر صراحة؛ الإصدار
    // الداخلي 104 مقصور عليها — قناة ويبهوك حقيقية لا يملك محوّل المحاكاة سكّها
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `insert into tenant_channels (id, tenant_id, name, kind, secret_hash)
         values ($1,$2,$3,$4, encode(digest($5, 'sha256'), 'hex'))
         returning id, name, kind, status, created_at as "createdAt"`,
        [cid, tenantId, String(name).trim().slice(0, 80), simulation ? 'local-simulation' : 'webhook-inbound', key]);
      // 106: قناة المحاكاة لا تُسلَّم سرًا قابلًا للاستخدام الخارجي أصلًا —
      // مدخلها الوحيد محلي موسوم بجلسة التاجر (simulate-inbound)
      return { channel: { ...r.rows[0], endpoint: `/api/channels/${cid}/inbound` }, secret: simulation ? null : key };
    });
  }

  async listChannels(user, tenantId) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select id, name, kind, status, created_at as "createdAt" from tenant_channels order by created_at');
      return { channels: r.rows.map((x) => ({ ...x, endpoint: `/api/channels/${x.id}/inbound` })) };
    });
  }

  async revokeChannel(user, tenantId, channelId) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        // الإيقاف متاح للمالك دائمًا — بما فيه قناة محجوزة بحالة مختلطة (101):
        // الحجر يوقف الدخول لكنه لا يسلب المالك سلطة الإيقاف النهائي.
        `update tenant_channels set status = 'revoked', revoked_at = now() where id = $1 and status in ('active', 'conflicted') returning id`, [channelId]);
      if (!r.rowCount) return { error: 404, message: 'قناة غير موجودة أو موقوفة بالفعل' };
      return { ok: true };
    });
  }

  // مسار وارد عمومي: لا جلسة مستخدم — المفتاح هو التفويض، والقاعدة نفسها تتحقق منه
  // وتصدر سياق المستأجر الموقّع (issue_channel_context بدور المصادقة فقط).
  // لا رسالة تُسجَّل قبل نجاح التحقق، ومعرّف الحدث يُبادأ بمعرّف القناة لعزل عدم التكرار بين القنوات.
  // فحص مفتاح القناة وإصدار سياقها الموقّع بلا تسجيل شيء — يعيد السياق الخام أو null.
  // يفصل المصادقة عن الحصص في طبقة HTTP: فشل المفتاح يُحسب إساءة IP، ونجاحه يُحسب حصة قناة.
  // --- محوّل واتساب الأعمال (048) ---
  async setChannelMetaConfig(user, tenantId, channelId, { phoneNumberId, verifyToken, appSecret, platform } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'إعداد واتساب للمالك فقط' };
    for (const v of [phoneNumberId, verifyToken, appSecret, platform]) {
      if (v != null && (typeof v !== 'string' || hasNul(v))) return { error: 400, message: 'نص غير مدعوم' };
    }
    if (platform != null && !['whatsapp', 'messenger'].includes(platform)) return { error: 400, message: 'المنصة whatsapp أو messenger فقط' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select set_channel_meta_config($1,$2,$3,$4,$5) as r', [channelId, phoneNumberId ?? null, verifyToken ?? null, appSecret ?? null, platform ?? 'whatsapp']);
      const out = r.rows[0].r;
      return out.error ? { error: 400, message: out.error } : { ok: true };
    });
  }

  // تأكيد اشتراك المنصة (GET): تحدٍّ برمز التحقق — بلا تسريب وجود القناة عند الخطأ
  async metaWebhookVerify(channelId, mode, token, challenge) {
    if (typeof channelId !== 'string' || !/^[a-z0-9_]{1,40}$/.test(channelId)) return { error: 404, message: 'غير موجود' };
    const r = await this.auth.query('select get_channel_meta_config($1) as c', [channelId]);
    const cfg = r.rows[0]?.c;
    if (!cfg) return { error: 404, message: 'غير موجود' };
    if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') return { error: 403, message: 'مرفوض' };
    const { timingSafeEqual } = await import('node:crypto');
    const a = Buffer.from(cfg.verifyToken), b = Buffer.from(token);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { error: 403, message: 'مرفوض' };
    const issued=(await this.auth.query('select issue_meta_channel_context($1,$2) as c',[channelId,cfg.revision])).rows[0]?.c;
    if(!issued)return{error:404,message:'غير موجود'};
    const sep=issued.indexOf(':');
    return withCtx(this.app,{userId:'',tenantId:issued.slice(0,sep),tenantSig:issued.slice(sep+1),sessionHash:null,channelId},async()=>({challenge}));
  }

  // حدث المنصة (POST): التحقق من توقيع HMAC على الجسم الخام قبل أي تحليل أو كتابة
  // الوارد تسجيل فقط في صندوق الوارد: ربط المرسِل الموقَّع (wa_id) بالمحادثة ليس
  // موافقة متسوّق على شروط، ولا رسالة واردة تنشئ أوردرًا أو تغيّر حالة مال — التأكيد
  // يمر بنموذج الأوردر المعتاد وبصمة الشروط وتحقق المالك الصريح.
  async metaWebhookInbound(channelId, rawBody, signature256) {
    if (typeof channelId !== 'string' || !/^[a-z0-9_]{1,40}$/.test(channelId)) return { error: 404, message: 'غير موجود' };
    if (typeof rawBody !== 'string' || !rawBody) return { error: 400, message: 'جسم مطلوب' };
    const r = await this.auth.query('select get_channel_meta_config($1) as c', [channelId]);
    const cfg = r.rows[0]?.c;
    if (!cfg) return { error: 404, message: 'غير موجود' };
    const { createHmac, timingSafeEqual } = await import('node:crypto');
    const expect = 'sha256=' + createHmac('sha256', cfg.appSecret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(expect), b = Buffer.from(typeof signature256 === 'string' ? signature256 : '');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { error: 401, message: 'توقيع غير صالح' };
    let payload;
    try { payload = JSON.parse(rawBody); } catch { return { error: 400, message: 'جسم JSON غير صالح' }; }
    const ctx = (await this.auth.query('select issue_meta_channel_context($1,$2) as c', [channelId,cfg.revision])).rows[0]?.c;
    if (!ctx) return { error: 404, message: 'غير موجود' };
    const sep = ctx.indexOf(':');
    const tenantId = ctx.slice(0, sep), tenantSig = ctx.slice(sep + 1);
    const results = [];
    const rejected = [];
    // متغيّر ماسنجر (092/P3): entry[].messaging[] بمعرّف صفحة = phone_number_id
    // المضبوط؛ هوية العميل PSID تُسجَّل psid:<digits> بلا استنتاج هاتف. إيصال
    // delivery بمعرّفات رسائل صريحة؛ read بالـ watermark غير مدعوم صراحةً.
    if (cfg.platform === 'messenger') {
      const { normalizeMessagingEvent } = await import('./providers/messenger-wire.mjs');
      for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
        if (typeof entry?.id !== 'string' || entry.id !== cfg.phoneNumberId) { rejected.push({ reason: 'page-mismatch' }); continue; }
        for (const ev of Array.isArray(entry.messaging) ? entry.messaging : []) {
          const n = normalizeMessagingEvent(ev);
          if (n.kind === 'malformed') { rejected.push({ reason: 'malformed-event' }); continue; }
          if (n.kind === 'unsupported') { rejected.push({ reason: n.reason }); continue; }
          if (n.recipientPageId !== cfg.phoneNumberId) { rejected.push({ reason: 'page-mismatch' }); continue; }
          if (n.kind === 'message') {
            const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) =>
              this._recordInbound(c, tenantId, {
                channel: 'webhook', channelId,
                customerName: 'زائر ماسنجر ' + n.senderPsid.slice(-4),
                body: n.text.slice(0, 4000),
                eventId: channelId + ':mid:' + n.mid.slice(0, 150),
                externalParticipant: ('psid:' + n.senderPsid).slice(0, 40),
                externalSender: ('psid:' + n.senderPsid).slice(0, 40),
              }));
            results.push(out.error ? { error: out.error, messageId: n.mid.slice(0, 150) } : { conversationId: out.conversationId, duplicate: !!out.duplicate });
            continue;
          }
          // delivery: لكل mid إيصال delivered بزمن الـ watermark (ميلي ثانية)
          for (const mid of n.mids) {
            const raw = { source: 'meta-webhook', id: mid.slice(0, 200), status: 'delivered', recipient_id: n.senderPsid, watermark: n.watermarkMs };
            const receiptAt = new Date(n.watermarkMs).toISOString();
            const verdict = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
              const opId = (await c.query('select find_outbound_by_mid($1) as o', [mid.slice(0, 200)])).rows[0]?.o;
              if (!opId) {
                const r = await c.query('select ingest_receipt_orphan_channel($1,$2,$3,$4,$5) as r', [mid.slice(0, 200), 'psid:' + n.senderPsid, 'delivered', receiptAt, raw]);
                return { orphan: true, ...(r.rows[0].r || {}) };
              }
              const r = await c.query('select ingest_receipt_channel($1,$2,$3,$4,$5,$6,$7) as r', [opId, mid.slice(0, 200), 'psid:' + n.senderPsid, 'delivered', receiptAt, raw, cfg.phoneNumberId]);
              return { outboundId: Number(opId), ...(r.rows[0].r || {}) };
            });
            results.push({ kind: 'status', statusId: mid.slice(0, 150), ...verdict });
          }
        }
      }
      return { processed: results.length, rejected, results };
    }
    // شكل حمولة WhatsApp Business: entry[].changes[].value.{messages,contacts,metadata}
    for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
      for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
        const v = change?.value;
        if (!v || change.field !== 'messages') continue;
        // توجيه الحساب المضبوط صارم (مراجعة 25): phone_number_id غائب أو مختلف = ليست
        // لهذه القناة — لا قبول صامت لرسالة لا نعرف رقم وجهتها
        if (v.metadata?.phone_number_id !== cfg.phoneNumberId) { rejected.push({ reason: 'phone-number-mismatch' }); continue; }
        const nameByWa = {};
        for (const ct of Array.isArray(v.contacts) ? v.contacts : [])
          if (ct?.wa_id) nameByWa[ct.wa_id] = ct.profile?.name || null;
        for (const msg of Array.isArray(v.messages) ? v.messages : []) {
          // دلالات صريحة لكل عنصر معطوب (مراجعة 25): عنصر مشوَّه يُرفض ويُحصى ولا
          // يُسقط الدفعة — NUL يُرفض هنا قبل أن ترفضه القاعدة بخطأ يجهض الباقي
          if (msg?.type !== 'text' || typeof msg?.text?.body !== 'string' || typeof msg?.id !== 'string' || typeof msg?.from !== 'string'
              || msg.text.body.includes('\0') || msg.id.includes('\0') || msg.from.includes('\0')) {
            rejected.push({ reason: 'malformed-message', messageId: typeof msg?.id === 'string' ? msg.id.slice(0, 150) : null });
            continue;
          }
          const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) =>
            this._recordInbound(c, tenantId, {
              channel: 'webhook', channelId,
              customerName: (nameByWa[msg.from] || msg.from).slice(0, 120),
              body: msg.text.body.slice(0, 4000),
              eventId: channelId + ':wamid:' + msg.id.slice(0, 150),
              externalParticipant: msg.from.slice(0, 40),
              externalSender: msg.from.slice(0, 40),
            }));
          results.push(out.error ? { error: out.error, messageId: msg.id } : { conversationId: out.conversationId, duplicate: !!out.duplicate });
        }
        // إيصالات الحالة (091/P3): تُغذّي سجل الصادر عبر مسار القناة الموقَّع.
        // الارتباط بمعرّف رسالة المزوّد؛ biz_opaque_callback_data يُحفظ في الدليل
        // الخام كارتباط غير سري فقط. إيصال يتيم يُحجر بلا لمس أي عملية.
        for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
          const shapeOk = st && typeof st.id === 'string' && st.id && st.id.length <= 200 && !st.id.includes('\0')
            && typeof st.recipient_id === 'string' && /^\d{7,15}$/.test(st.recipient_id)
            && typeof st.timestamp === 'string' && /^\d{1,12}$/.test(st.timestamp);
          if (!shapeOk || !['sent', 'delivered', 'read', 'failed'].includes(st.status)) {
            rejected.push({ reason: 'malformed-status', statusId: typeof st?.id === 'string' ? st.id.slice(0, 150) : null });
            continue;
          }
          const mid = st.id.slice(0, 200);
          const raw = { source: 'meta-webhook', id: mid, status: st.status, recipient_id: st.recipient_id, timestamp: st.timestamp,
            ...(typeof st.biz_opaque_callback_data === 'string' ? { biz_opaque_callback_data: st.biz_opaque_callback_data.slice(0, 200) } : {}) };
          const receiptAt = new Date(Number(st.timestamp) * 1000).toISOString();
          const verdict = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
            const opId = (await c.query('select find_outbound_by_mid($1) as o', [mid])).rows[0]?.o;
            if (!opId) {
              const r = await c.query('select ingest_receipt_orphan_channel($1,$2,$3,$4,$5) as r', [mid, '+' + st.recipient_id, st.status, receiptAt, raw]);
              return { orphan: true, ...(r.rows[0].r || {}) };
            }
            const r = await c.query('select ingest_receipt_channel($1,$2,$3,$4,$5,$6,$7) as r', [opId, mid, '+' + st.recipient_id, st.status, receiptAt, raw, cfg.phoneNumberId]);
            return { outboundId: Number(opId), ...(r.rows[0].r || {}) };
          });
          results.push({ kind: 'status', statusId: mid.slice(0, 150), ...verdict });
        }
      }
    }
    return { processed: results.length, rejected, results };
  }

  // --- صندوق وارد ويبهوك المتاجر (098/P5) ---
  // ضبط الاتصال: مالك فقط، والدالة نفسها تعيد فحص الجلسة والملكية.
  async setStoreConnectionConfig(user, tenantId, channelId, { platform, storeId, webhookSecret } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'إعداد المتجر للمالك فقط' };
    for (const v of [platform, storeId, webhookSecret]) {
      if (v != null && (typeof v !== 'string' || hasNul(v))) return { error: 400, message: 'نص غير مدعوم' };
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select set_store_connection_config($1,$2,$3,$4) as r', [channelId, platform ?? null, storeId ?? null, webhookSecret ?? null]);
      const out = r.rows[0].r;
      return out.error ? { error: 400, message: out.error } : { ok: true };
    });
  }

  // حل حالة مختلطة (101): قرار مالك صريح بأي إعداد يبقى — لا قاعدة آلية ولا حذف صامت
  async resolveChannelConfigConflict(user, tenantId, channelId, { keep } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'للمالك فقط' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const out = (await c.query('select resolve_channel_config_conflict($1,$2) as r', [channelId, keep ?? null])).rows[0].r;
      return out.error ? { error: 400, message: out.error } : out;
    });
  }

  async listStoreEvents(user, tenantId, channelId) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'سجل وارد المتجر للمالك فقط' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('select list_store_events($1, 100) as r', [channelId]);
      return { events: r.rows[0].r || [] };
    });
  }

  // حدث ويبهوك متجر (POST عام): HMAC-SHA256 على الجسم الخام بسرّ الاتصال قبل
  // أي تحليل أو كتابة. كل حدث موقَّع يُخزَّن متينًا بحكمه: applied عند تطابق
  // المتجر وتعرّف المحوّل، quarantined عند أي انحراف، duplicate عند إعادة
  // التسليم. لا حدث هنا يلمس منتجًا أو أوردرًا أو مخزونًا — تطبيق التغييرات
  // التجارية مسار لاحق منفصل يقرأ الصندوق.
  async storeWebhookInbound(channelId, rawBody, signature256) {
    if (typeof channelId !== 'string' || !/^[a-z0-9_]{1,40}$/.test(channelId)) return { error: 404, message: 'غير موجود' };
    if (typeof rawBody !== 'string' || !rawBody) return { error: 400, message: 'جسم مطلوب' };
    const r = await this.auth.query('select get_store_connection_config($1) as c', [channelId]);
    const cfg = r.rows[0]?.c;
    if (!cfg) return { error: 404, message: 'غير موجود' };
    const expect = 'sha256=' + createHmac('sha256', cfg.webhookSecret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(expect), b = Buffer.from(typeof signature256 === 'string' ? signature256 : '');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { error: 401, message: 'توقيع غير صالح' };
    let payload;
    try { payload = JSON.parse(rawBody); } catch { return { error: 400, message: 'جسم JSON غير صالح' }; }
    const ctx = (await this.auth.query('select issue_store_channel_context($1,$2) as c', [channelId,cfg.revision])).rows[0]?.c;
    if (!ctx) return { error: 404, message: 'غير موجود' };
    const sep = ctx.indexOf(':');
    const tenantId = ctx.slice(0, sep), tenantSig = ctx.slice(sep + 1);
    const rawHash = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    let ev;
    if (cfg.platform === 'wuilt') {
      const { normalizeWuiltEvent } = await import('./providers/wuilt-exploratory.mjs');
      const n = normalizeWuiltEvent(payload);
      if (n.state !== 'ok') {
        ev = { platform: cfg.platform, storeId: cfg.storeId, eventType: 'unparsed', eventId: rawHash.slice(0, 60),
               emittedAt: null, payload, verdict: 'quarantined', note: 'invalid-envelope:' + n.reason };
      } else {
        const e = n.event;
        const match = e.storeId === cfg.storeId;
        ev = { platform: e.platform, storeId: e.storeId, eventType: e.eventType, eventId: e.eventId.slice(0, 200),
               emittedAt: e.emittedAt, payload, verdict: match ? 'applied' : 'quarantined', note: match ? null : 'store-mismatch' };
      }
    } else {
      ev = { platform: cfg.platform, storeId: cfg.storeId, eventType: 'unparsed', eventId: rawHash.slice(0, 60),
             emittedAt: null, payload, verdict: 'quarantined', note: 'unsupported-platform' };
    }
    ev.key = `${ev.platform}:${ev.storeId}:${ev.eventType}:${ev.eventId}`;
    return withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
      const out = (await c.query('select ingest_store_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as r',
        [ev.platform, ev.storeId, ev.eventType, ev.eventId, ev.emittedAt, ev.key, rawHash, JSON.stringify(ev.payload), ev.verdict, ev.note ?? null])).rows[0].r;
      return out.error ? { error: 400, message: out.error } : { ok: true, ...out };
    });
  }

  async channelKeyContext(channelId, key) {
    if (!key || typeof key !== 'string') return null;
    const r = await this.auth.query('select issue_channel_context($1, $2) as ctx', [channelId, key]);
    return (r.rows[0] && r.rows[0].ctx) || null;
  }

  // 104: سكّ سياق القناة داخليًا لمحوّل المحاكاة المحلي فقط (المنصة تلعب دور
  // محوّل القناة في البيئة المحلية)، ثم المرور بمسار الوبهوك نفسه حرفيًا — نفس
  // التحققات ونفس الدوال ونفس البوابات. القناة الموقوفة أو قناة مستأجر آخر 401.
  async channelInboundInternal(tenantId, channelId, payload) {
    const r = await this.auth.query('select issue_channel_context_internal($1, $2) as ctx', [channelId, tenantId]);
    const raw = r.rows[0] && r.rows[0].ctx;
    if (!raw) return { error: 401, message: 'قناة غير فعالة لهذا المستأجر' };
    return this.channelInbound(channelId, payload, raw);
  }

  // Commit-side source binding; the DB ingress trigger takes the same lock.
  async _fenceConversationCommit(c, tenantId, channelId, payload) {
    if (!payload.conversationId) return null;
    await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['conversation:' + tenantId + ':' + payload.conversationId]);
    const src = payload.consentSource;
    if (!src) return null; // Explicit channel events retain their existing contract.
    if (typeof src.messageId !== 'string' || !/^[0-9]+$/.test(String(src.ingressSeq || '')))
      return { error: 409, code: 'conversation_changed', message: 'تغيّرت المحادثة بعد الموافقة — راجع آخر رسالة واعرض الملخص من جديد' };
    const current = (await c.query(
      `select m.id, m.ingress_seq::text as seq from inbox_messages m join conversations cv on cv.id=m.conversation_id
       where m.tenant_id=$1 and m.conversation_id=$2 and cv.channel_id=$3 and m.direction='inbound'
         and m.message_origin='shopper'
       order by m.ingress_seq desc limit 1`, [tenantId, payload.conversationId, channelId])).rows[0];
    if (!current || current.id !== src.messageId || current.seq !== String(src.ingressSeq))
      return { error: 409, code: 'conversation_changed', message: 'تغيّرت المحادثة بعد الموافقة — راجع آخر رسالة واعرض الملخص من جديد' };
    return null;
  }

  // raw: سياق صادر من channelKeyContext في نفس الطلب — لا يُقبل من العميل إطلاقًا.
  // type الافتراضي message؛ النوع order يستقبل حدث أوردر حقيقي (دالة القاعدة تحسب الماليات).
  async channelInbound(channelId, payload, raw) {
    if (!raw) return { error: 401, message: 'مفتاح قناة غير صالح أو القناة موقوفة' };
    const { customerName, body, eventId, conversationId, type = 'message' } = payload;
    if (typeof type !== 'string' || !['message', 'order', 'order_confirm', 'booking'].includes(type))
      return { error: 400, message: 'نوع الحدث message أو order أو order_confirm أو booking فقط' };
    if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 200)
      return { error: 400, message: 'معرّف الحدث نص غير فارغ حتى 200 حرف' };
    if (conversationId != null && typeof conversationId !== 'string')
      return { error: 400, message: 'معرّف المحادثة نص فقط' };
    if (anyNul(payload)) return { error: 400, message: 'نص غير مدعوم' };
    const sep = raw.indexOf(':');
    const tenantId = raw.slice(0, sep), tenantSig = raw.slice(sep + 1);
    if (type === 'order') {
      const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
        const stale = await this._fenceConversationCommit(c, tenantId, channelId, payload);
        return stale || this._channelOrderInbound(c, tenantId, { channelId, ...payload, eventId: channelId + ':' + eventId });
      });
      return out.error ? out : { channel: 'webhook', simulated: false, ...out };
    }
    if (type === 'booking') {
      const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
        const stale = await this._fenceConversationCommit(c, tenantId, channelId, payload);
        return stale || this._channelBookingInbound(c, tenantId, { channelId, ...payload, eventId: channelId + ':' + eventId });
      });
      return out.error ? out : { channel: 'webhook', simulated: false, ...out };
    }
    if (type === 'order_confirm') {
      const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) => {
        const stale = await this._fenceConversationCommit(c, tenantId, channelId, payload);
        return stale || this._channelOrderConfirmInbound(c, tenantId, { channelId, orderId: payload.orderId, eventId: channelId + ':' + eventId, conversationId, customerName, termsFingerprint: payload.termsFingerprint, sender: payload.sender });
      });
      return out.error ? out : { channel: 'webhook', simulated: false, ...out };
    }
    // تحقق النوع والطول على مدخل عمومي غير موثوق: لا كائنات ولا مصفوفات ولا أجسام ضخمة
    if (typeof body !== 'string' || !body.trim())
      return { error: 400, message: 'نص الرسالة ومعرّف الحدث مطلوبان كنصوص غير فارغة' };
    if (body.length > 4000 || (customerName != null && (typeof customerName !== 'string' || customerName.length > 120)))
      return { error: 400, message: 'تجاوز الحدود: النص 4000 حرف، معرّف الحدث 200، اسم العميل 120' };
    // 052: المحوّل يستطيع تثبيت المحادثة بمشارك خارجي (مثل wa_id) وتسجيل المُرسِل —
    // التثبيت يربط الأوردرات والتأكيدات اللاحقة بهوية المتسوّق نفسها
    const { externalParticipant = null, sender = null } = payload;
    for (const h of [externalParticipant, sender])
      if (h != null && (typeof h !== 'string' || !h.trim() || h.length > 60 || /[\u0000-\u001f]/.test(h)))
        return { error: 400, message: 'مقابض الهوية نص من 1 إلى 60 حرفًا بلا محارف تحكم' };
    const out = await withCtx(this.app, { userId: '', tenantId, tenantSig, sessionHash: null, channelId }, async (c) =>
      this._recordInbound(c, tenantId, { channel: 'webhook', channelId, customerName, body, eventId: channelId + ':' + eventId, conversationId, externalParticipant: externalParticipant ? externalParticipant.trim() : null, externalSender: sender ? sender.trim() : null }));
    return out.error ? out : { channel: 'webhook', simulated: false, ...out };
  }

  // حدث حجز عبر قناة (084): اختيار المتسوق خانةً من عرض محادثة قائم — نسب فقط بلا
  // تفويض: الخانة يجب أن تكون من المعروض في العرض، ثم تُعاد بوابات الإنشاء كاملة
  // (قفل المنتج، إعادة حساب المسارب، السعة) في قلب الإنشاء المشترك. idempotent بالحدث.
  async _channelBookingInbound(c, tenantId, { channelId, offerId, startsAt, customerName, phone, resourceId = null, eventId, conversationId, sender = null, expect = null }) {
    if (typeof offerId !== 'string' || !offerId.trim() || offerId.length > 40)
      return { error: 400, message: 'مرجع العرض (offerId) نص حتى 40 حرفًا' };
    if (typeof conversationId !== 'string' || !conversationId.trim())
      return { error: 400, message: 'معرّف المحادثة مطلوب' };
    if (typeof customerName !== 'string' || !customerName.trim() || customerName.trim().length > 120)
      return { error: 400, message: 'اسم العميل نص من 1 إلى 120 حرف' };
    const phoneNorm = normalizePhone(phone);
    if (!isValidEgyptianMobile(phoneNorm)) return { error: 400, message: 'رقم هاتف مصري غير صالح — الصيغة 01xxxxxxxxx' };
    const startsMs = +new Date(startsAt);
    if (isNaN(startsMs)) return { error: 400, message: 'خانة غير صالحة' };
    if (resourceId != null && (typeof resourceId !== 'string' || !resourceId.trim() || resourceId.length > 40))
      return { error: 400, message: 'معرّف المورد نص حتى 40 حرفًا' };
    if (sender != null && (typeof sender !== 'string' || !sender.trim() || sender.length > 60 || /[\u0000-\u001f]/.test(sender)))
      return { error: 400, message: 'مقبض المتسوّق (sender) نص من 1 إلى 60 حرفًا بلا محارف تحكم' };
    const seen = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
    if (seen.rows[0]) return { conversationId: seen.rows[0].conversation_id, duplicate: true };
    const own = await c.query('select external_participant from conversations where id = $1 and tenant_id = $2 and channel_id = $3', [conversationId, tenantId, channelId]);
    if (!own.rows[0]) return { error: 404, message: 'محادثة غير موجودة' };
    // نسب العرض: يطابق مستأجر الحدث ومحادثته، والخانة المطلوبة من المعروضة فيه — بلا شرط
    // حالة (يوازي 059: الحالة ليست بوابة بأي اتجاه)
    const of = await c.query('select id, product_id, slots, title_snapshot from booking_offers where id = $1 and tenant_id = $2 and conversation_id = $3', [offerId.trim(), tenantId, conversationId]);
    if (!of.rows[0]) return { error: 409, message: 'مرجع العرض لا يطابق المحادثة' };
    const offered = (of.rows[0].slots || []).some((sl) => +new Date(sl.startsAt) === startsMs
      && (resourceId == null || (sl.resourceId || null) === resourceId));
    if (!offered) return { error: 409, message: 'الخانة المطلوبة ليست من المعروض في هذا العرض' };
    const shopper = (sender && sender.trim()) || own.rows[0].external_participant || null;
    await c.query('savepoint channel_booking');
    let out;
    try {
      out = await this._createBookingCore(c, tenantId, { productId: of.rows[0].product_id, customerName, phone: phoneNorm,
        startsMs, resourceId: resourceId ? resourceId.trim() : null, externalEventId: eventId, expect,
        provenance: { channelId, conversationId, shopperHandle: shopper, offerId: offerId.trim() } });
    } catch (e) {
      await c.query('rollback to savepoint channel_booking');
      if (e.code === '23505') {
        const orig = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
        if (orig.rows[0]) return { conversationId: orig.rows[0].conversation_id, duplicate: true };
        return { error: 409, message: 'تعارض إنشاء متزامن — أعد المحاولة' };
      }
      throw e;
    }
    if (out.error) { await c.query('rollback to savepoint channel_booking'); return out; }
    const when = new Intl.DateTimeFormat('ar-EG', { timeZone: out.timezone, dateStyle: 'full', timeStyle: 'short' }).format(new Date(out.booking.startsAt));
    const rec = await this._recordInbound(c, tenantId, { channel: 'webhook', channelId, customerName,
      body: `حجز جديد: ${of.rows[0].title_snapshot} — ${when} (بانتظار التأكيد)`,
      eventId, conversationId, externalSender: sender ? sender.trim() : null,systemOrigin:true });
    if (rec.error) throw new Error('channel_booking: inbox record failed');
    return { conversationId, booking: out.booking };
  }

  // تأكيد العميل لطلبه داخل المحادثة (043): ذرّي مع سجل الحدث، idempotent،
  // ولا يخصم مخزونًا — تأكيد المالك خطوة منفصلة. المحادثة تُتحقق قبل أي كتابة.
  async _channelOrderConfirmInbound(c, tenantId, { channelId, orderId, eventId, conversationId, customerName, termsFingerprint, sender = null }) {
    if (typeof orderId !== 'string' || !orderId.trim() || orderId.length > 40)
      return { error: 400, message: 'معرّف الأوردر مطلوب' };
    // 052: مُرسِل التأكيد يجب أن يطابق المقبض المربوط بالأوردر (أو المثبَّت على المحادثة)
    if (sender != null && (typeof sender !== 'string' || !sender.trim() || sender.length > 60 || /[\u0000-\u001f]/.test(sender)))
      return { error: 400, message: 'مقبض المتسوّق (sender) نص من 1 إلى 60 حرفًا بلا محارف تحكم' };
    // 045+047: التأكيد مقيد بمحادثة بعينها وببصمة الشروط الكاملة التي رآها العميل —
    // الإجمالي وحده لا يكفي: استبدال بنفس السعر أو تعديل عنوان/دفع يبقيه كما هو
    if (typeof conversationId !== 'string' || !conversationId.trim())
      return { error: 400, message: 'معرّف المحادثة مطلوب لتأكيد العميل' };
    if (typeof termsFingerprint !== 'string' || !termsFingerprint.trim() || termsFingerprint.length > 64)
      return { error: 400, message: 'بصمة الشروط (termsFingerprint) إلزامية للتأكيد — تُؤخذ من الملخص المعروض على العميل' };
    const seen = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
    if (seen.rows[0]) return { conversationId: seen.rows[0].conversation_id, duplicate: true };
    const own = await c.query('select 1 from conversations where id = $1 and tenant_id = $2 and channel_id = $3', [conversationId, tenantId, channelId]);
    if (!own.rowCount) return { error: 404, message: 'محادثة غير موجودة' };
    await c.query('savepoint channel_confirm');
    let r;
    try {
      r = await c.query('select channel_order_confirm($1,$2,$3,$4) as o', [orderId.trim(), conversationId, termsFingerprint.trim(), sender ? sender.trim() : null]);
    } catch (e) {
      if(e.code==='22023'&&e.message==='fresh shopper consent required after review'){await c.query('rollback to savepoint channel_confirm');return{error:409,code:'fresh_consent_required',message:'اعرض الملخص الحالي واطلب موافقة جديدة من العميل.'};}
      if(e.code==='22023'&&e.message==='order messages require review'){await c.query('rollback to savepoint channel_confirm');return{error:409,code:'order_messages_review_required',message:'رسائل العميل بعد الملخص محتاجة مراجعة قبل تأكيد الطلب.'};}
      if(e.code==='22023'&&e.message==='merchant payment method unavailable'){await c.query('rollback to savepoint channel_confirm');return{error:409,code:'payment_method_unavailable',message:'طريقة الدفع لم تعد متاحة في المتجر. راجع الطرق الحالية واعرض ملخصًا جديدًا قبل التأكيد.'};}
      await c.query('rollback to savepoint channel_confirm');
      throw e;
    }
    const out = r.rows[0].o;
    if (out.error) {
      await c.query('rollback to savepoint channel_confirm');
      // 052: عدم الوجود/عدم تطابق المُرسِل 404 موحّد بلا كشف؛ شروط متقادمة 409
      return { error: out.status404 ? 404 : 409, message: out.error, staleTerms: out.staleTerms === true };
    }
    const rec = await this._recordInbound(c, tenantId, { channel: 'webhook', channelId, customerName, body: `تأكيد العميل للطلب ${orderId}`, eventId, conversationId, externalSender: sender ? sender.trim() : null,systemOrigin:true });
    if (rec.error) throw new Error('channel_order_confirm: inbox record failed');
    // 049: بعد موافقة العميل على الشروط المعروضة، تُحاول سياسة المالك التأكيد
    // التلقائي في نفس المعاملة (كاش أو تحويل موثّق فقط، ضمن السقوف المسلسلة 050).
    // دقة الصياغة بعد 052: الموافقة = بصمة الشروط + محادثة القناة + مقبض متسوّق
    // مطابق للمربوط بالأوردر. حين تكون المحادثة مثبّتة بمشارك خارجي من ويبهوك
    // موقَّع (wa_id) فالمطابقة بهوية موثّقة من مزوّد المنصة؛ وحين يصرّح محوّل
    // القناة بالمُرسِل فالمطابقة بمصداقية مفتاح القناة لا بتوقيع المنصة. الرفض
    // ليس خطأ — يبقى الأوردر customer_confirmed لتأكيد المالك اليدوي المعتاد.
    const ac = await c.query('select auto_confirm_if_policy($1) as r', [orderId.trim()]);
    const auto = ac.rows[0]?.r || { auto: false };
    return { conversationId: rec.conversationId, confirm: out, autoConfirm: auto.auto === true ? { orderId: auto.orderId, status: auto.status, stockLeft: auto.stockLeft } : { auto: false } };
  }

  // حدث أوردر عبر قناة: الدالة المحدّدة الصلاحية (039) تحسب الماليات من القاعدة فقط،
  // والحدث يُسجَّل في الوارد في نفس المعاملة — إما أوردر + سجل معًا أو لا شيء.
  // إعادة التسليم (نفس eventId) تعيد النتيجة الأصلية بلا أوردر ثانٍ.
  async _channelOrderInbound(c, tenantId, { channelId, productId, qty, customerName, phone, governorate, eventId, conversationId, addressDetails, landmark, notes, paymentMethod, paymentReference, sender = null, quoteId = null }) {
    if (typeof productId !== 'string' || !productId) return { error: 400, message: 'معرّف المنتج مطلوب' };
    // 059: مرجع المسودة نسب تتبع فقط — لا يفوّض شيئًا؛ الدالة ترفض مرجعًا لا يطابق
    // محادثة/منتج/كمية الحدث، ولا تنشئ المسودة أوردرًا بنفسها مهما بدت مكتملة الحقول
    if (quoteId != null && (typeof quoteId !== 'string' || !quoteId.trim() || quoteId.length > 40))
      return { error: 400, message: 'مرجع المسودة (quoteId) نص حتى 40 حرفًا' };
    // 052: مقبض المتسوّق المرسِل اختياري لكن إن ورد يُتحقق ويُربط بالأوردر والمحادثة
    if (sender != null && (typeof sender !== 'string' || !sender.trim() || sender.length > 60 || /[\u0000-\u001f]/.test(sender)))
      return { error: 400, message: 'مقبض المتسوّق (sender) نص من 1 إلى 60 حرفًا بلا محارف تحكم' };
    if (!Number.isInteger(qty) || qty < 1 || qty > INPUT_LIMITS.qtyMax)
      return { error: 400, message: `الكمية عدد صحيح من 1 إلى ${INPUT_LIMITS.qtyMax}` };
    if (typeof customerName !== 'string' || !customerName.trim() || customerName.trim().length > INPUT_LIMITS.customerName)
      return { error: 400, message: `اسم العميل نص من 1 إلى ${INPUT_LIMITS.customerName} حرف` };
    const phoneNorm = normalizePhone(phone);
    if (!isValidEgyptianMobile(phoneNorm)) return { error: 400, message: 'رقم هاتف مصري غير صالح — الصيغة 01xxxxxxxxx' };
    if (typeof governorate !== 'string' || !governorate.trim() || governorate.length > 60)
      return { error: 400, message: 'المحافظة مطلوبة' };
    // 041: العنوان التفصيلي إلزامي من القناة — أوردر بلا عنوان قابل للشحن ليس أوردرًا حقيقيًا
    const detailsErr = validateOrderDetails({ addressDetails, landmark, notes, paymentMethod, paymentReference, requireAddress: true });
    if (detailsErr) return { error: 400, message: detailsErr };
    const seen = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
    if (seen.rows[0]) return { conversationId: seen.rows[0].conversation_id, duplicate: true };
    // مراجعة 18 (blocker): المحادثة المطلوبة تُتحقق قبل أي كتابة — وجودًا وملكيةً لهذه
    // القناة تحديدًا. كان الفحص بعد الدالة فيرتكب أوردر يتيم ثم 404، وكل إعادة تضيف
    // أوردرًا (لا سجل حدث). الآن: 404 بلا أي أثر — لا أوردر ولا رسالة ولا محادثة.
    if (conversationId) {
      const own = await c.query('select 1 from conversations where id = $1 and tenant_id = $2 and channel_id = $3', [conversationId, tenantId, channelId]);
      if (!own.rowCount) return { error: 404, message: 'محادثة غير موجودة' };
    }
    // 045: المحادثة إلزامية لربط تأكيد العميل لاحقًا — تُنشأ الآن إن غابت (بنفس سقف القناة).
    // 052: مع مقبض متسوّق تُعاد المحادثة المثبّتة له أولًا (048: قيد فريد لكل مشارك/قناة)
    if (!conversationId) {
      if (sender) {
        const ex = await c.query('select id from conversations where channel_id = $1 and external_participant = $2', [channelId, sender.trim()]);
        if (ex.rows[0]) conversationId = ex.rows[0].id;
      }
    }
    if (!conversationId) {
      const cap = Number(process.env.CHANNEL_MAX_CONVS_PER_HOUR || 100);
      const recent = await c.query(
        'select count(*)::int n from conversations where channel_id = $1 and created_at > now() - interval \'1 hour\'', [channelId]);
      if (recent.rows[0].n >= cap) return { error: 429, message: 'تجاوزت القناة سقف المحادثات الجديدة للساعة — أعد المحاولة لاحقًا' };
      // سباق أول أوردرين متزامنين لمرسِل جديد (فريد 048): الخاسر يتبنّى محادثة الفائز —
      // بلا هذا كان اصطدام الفريد يُصنَّف خطأً duplicate حدث فيُفقد الأوردر بصمت (مراجعة 28)
      await c.query('savepoint channel_conv');
      try {
        const conv = await c.query(
          'insert into conversations (id, tenant_id, channel, customer_name, channel_id, external_participant) values ($1,$2,$3,$4,$5,$6) returning id',
          [id('cnv'), tenantId, 'webhook', customerName.trim(), channelId, sender ? sender.trim() : null]);
        conversationId = conv.rows[0].id;
      } catch (e) {
        if (e.code === '23505' && sender) {
          await c.query('rollback to savepoint channel_conv');
          const won = await c.query('select id from conversations where channel_id = $1 and external_participant = $2', [channelId, sender.trim()]);
          if (!won.rows[0]) throw e;
          conversationId = won.rows[0].id;
        } else throw e;
      }
    }
    await c.query('savepoint channel_order');
    try {
      const r = await c.query('select channel_order_create($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as o',
        [productId, qty, customerName.trim(), phoneNorm, governorate.trim(), addressDetails.trim(), landmark ?? null, notes ?? null, paymentMethod ?? null, paymentReference ?? null, conversationId, sender ? sender.trim() : null, quoteId ? quoteId.trim() : null]);
      const o = r.rows[0] && r.rows[0].o;
      if (!o) throw new Error('channel_order_create: no result');
      if (o.error) {
        await c.query('rollback to savepoint channel_order');
        // الرصيد الدقيق للمخزون لا يخرج لطالب القناة (خصوصية المتسوق) — يبقى داخليًا فقط
        return { error: o.status404 ? 404 : o.status409 ? 409 : o.status429 ? 429 : 400, message: o.error };
      }
      // سجل الحدث في الوارد: محادثة العميل (قائمة لهذه القناة أو جديدة) + رسالة ملخص موسومة بالأوردر
      let convId = conversationId;
      if (!convId) {
        const conv = await c.query(
          'insert into conversations (id, tenant_id, channel, customer_name, channel_id) values ($1,$2,$3,$4,$5) returning id',
          [id('cnv'), tenantId, 'webhook', customerName.trim(), channelId]);
        convId = conv.rows[0].id;
      }
      const summary = `طلب جديد: ${o.order.productTitle} ×${qty} — الإجمالي ${o.order.total} جنيه (ملخص بانتظار التأكيد)`;
      await c.query(
        `insert into inbox_messages (id, tenant_id, conversation_id, direction, body, external_event_id, external_sender,message_origin)
         values ($1,$2,$3,'inbound',$4,$5,$6,'system')`, [id('msg'), tenantId, convId, summary, eventId, sender ? sender.trim() : null]);
      return { conversationId: convId, order: o.order };
    } catch (e) {
      if (e.code === '23505') {
        await c.query('rollback to savepoint channel_order');
        const orig = await c.query('select conversation_id from inbox_messages where tenant_id = $1 and external_event_id = $2', [tenantId, eventId]);
        if (orig.rows[0]) return { conversationId: orig.rows[0].conversation_id, duplicate: true };
        // مراجعة 28: لا duplicate بلا حدث مسجل فعلًا — ذلك كان يفقد أوردرًا بصمت
        return { error: 409, message: 'تعارض إنشاء متزامن — أعد المحاولة' };
      }
      if(e.code==='22023'&&e.message==='merchant payment method unavailable')return{error:409,code:'payment_method_unavailable',message:'طريقة الدفع لم تعد متاحة في المتجر. راجع الطرق الحالية واختر طريقة متاحة قبل إعادة عرض الملخص.'};
      if (e.code === '42501' || e.code === '23503') return { error: 404, message: 'محادثة غير موجودة' }; // 038: قناة أخرى/محاكاة — 404 موحد
      throw e;
    }
  }

  async listConversations(user, tenantId, {cursor=null}={}) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    let boundary=null,asOf=new Date().toISOString();const key=createHmac('sha256',orderCursorSecret).update('conversations:'+user._sessionHash).digest();
    if(cursor){try{if(typeof cursor!=='string'||cursor.length>2048||cursor.split('.').length!==2)throw Error();const [data,sig]=cursor.split('.'),expected=createHmac('sha256',key).update(data).digest('hex');if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))throw Error();const x=JSON.parse(Buffer.from(data,'base64url'));if(x.tenant!==tenantId||typeof x.asOf!=='string'||Number.isNaN(Date.parse(x.asOf))||typeof x.at!=='string'||Number.isNaN(Date.parse(x.at))||!/^cnv_[0-9a-f]{18}$/.test(x.id))throw Error();boundary=x;asOf=x.asOf;}catch{return{error:400,message:'مؤشر محادثات غير صالح'};}}

    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query("set local statement_timeout='3000ms'");
      const r = await c.query(
        `select cv.id, cv.created_at::text as "cursorAt", cv.channel, cv.customer_name as "customerName", cv.status,
                cv.assigned_to as "assignedTo",
                exists(select 1 from inbox_messages m where m.conversation_id=cv.id and m.suggestion is not null) as "hasDraft",
                (select body from inbox_messages m where m.conversation_id = cv.id and m.direction<>'note' order by ingress_seq desc limit 1) as "lastMessage",
                (select count(*)::int from inbox_messages m where m.conversation_id=cv.id and m.direction='note') as "internalNoteCount",
                (select count(*)::int from inbox_messages m where m.conversation_id = cv.id and m.direction<>'note') as "messageCount",
                (select max(m.created_at) from inbox_messages m where m.conversation_id = cv.id) as "lastActivityAt"
         from conversations cv where cv.tenant_id=$4 and cv.created_at<=$1::timestamptz and ($2::timestamptz is null or (cv.created_at,cv.id)<($2::timestamptz,$3::text)) order by cv.created_at desc,cv.id desc limit 51`, [asOf,boundary?.at||null,boundary?.id||null,tenantId]);
      const rows=r.rows.slice(0,50);let nextCursor=null;if(r.rows.length>50){const last=rows.at(-1),data=Buffer.from(JSON.stringify({tenant:tenantId,asOf,at:last.cursorAt,id:last.id})).toString('base64url');nextCursor=data+'.'+createHmac('sha256',key).update(data).digest('hex');}return{conversations:rows.map(({cursorAt,...r})=>r),nextCursor,asOf,hasMore:r.rows.length>50};
    });
  }

  async conversationState(user,tenantId,conversationId,{status,expectedStatus}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    if(!['open','resolved'].includes(status)||!['open','resolved'].includes(expectedStatus))return {error:400,message:'حالة محادثة غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const current=(await c.query('select status from conversations where id=$1 and tenant_id=$2 for update',[conversationId,tenantId])).rows[0];
      if(!current)return {error:404,message:'محادثة غير موجودة'};
      if(current.status!==expectedStatus)return {error:409,message:'حالة المحادثة اتغيرت، أعد تحميلها'};
      await c.query('update conversations set status=$1 where id=$2 and tenant_id=$3',[status,conversationId,tenantId]);
      return {status,externalSend:false};
    });
  }
  async _matchNabihLesson(c,tenantId,text){
    const norm=t=>String(t||'').toLowerCase().replace(/[\u064B-\u0652\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
    const msg=norm(text);if(!msg)return null;const mt=new Set(msg.split(' ').filter(w=>w.length>1));
    const rows=(await c.query('select id, question, answer from nabih_lessons where tenant_id=$1 order by created_at desc,id',[tenantId])).rows;
    let best=null,bs=0;
    for(const l of rows){const q=norm(l.question);if(!q)continue;let sc=0;if(msg===q||msg.includes(q)||q.includes(msg))sc=1;else{const qt=q.split(' ').filter(w=>w.length>1);if(qt.length){sc=qt.filter(w=>mt.has(w)).length/qt.length;}}
      if(sc>bs){bs=sc;best=l;}}
    return bs>=0.7?best:null;
  }
  async listConversationReads(user,tenantId){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const r=await c.query('select conversation_id, read_count from conversation_reads where tenant_id=$1 and user_id=$2',[tenantId,user.id]);const reads={};for(const x of r.rows)reads[x.conversation_id]=x.read_count;return{reads};});
  }
  async markConversationRead(user,tenantId,{conversationId,count}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    if(typeof conversationId!=='string'||!conversationId||conversationId.length>100||!Number.isInteger(count)||count<0||count>1000000)return{error:400,message:'بيانات غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select 1 from conversations where id=$1 and tenant_id=$2',[conversationId,tenantId])).rows[0])return{error:404,message:'المحادثة مش موجودة'};
      await c.query('insert into conversation_reads(tenant_id,user_id,conversation_id,read_count)values($1,$2,$3,$4) on conflict(user_id,conversation_id) do update set read_count=greatest(conversation_reads.read_count,excluded.read_count),updated_at=now()',[tenantId,user.id,conversationId,count]);
      return{ok:true};
    });
  }
  _upsetScore(text){
    const t=String(text||'').toLowerCase().replace(/[\u064B-\u0652\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه');
    const w=['زهقت','زعلان','متضايق','وحش','سيء','سيئ','مش راضي','نصب','نصابين','حرامي','مستني من','اتاخر','اتاخرت','تاخير','متاخر','مردتوش','محدش رد','عايز فلوسي','استرجاع','ارجع فلوسي','هشتكي','شكوي','غلط','بايظ','تالف','مش وصل','لسه مجاش','لم يصل','bad','angry','scam','refund','late','never arrived','worst','متقرف','فضيحه'];
    return w.filter(x=>t.includes(x)).length;
  }
  _taskAccess(user,tenantId){return this.access(user,tenantId,'inbox');}
  async listTasks(user,tenantId,{status='open'}={}){
    const a=await this._taskAccess(user,tenantId);if(a.error)return a;
    if(!['open','done','all'].includes(status))return{error:400,message:'حالة غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>({tasks:(await c.query(`select id,kind,title,note,due_at as "dueAt",status,urgent,assigned_to as "assignedTo",conversation_id as "conversationId",outcome,created_at as "createdAt",done_at as "doneAt" from tasks where tenant_id=$1 and ($2='all' or status=$2) order by urgent desc, due_at asc nulls last, created_at desc limit 200`,[tenantId,status])).rows,internalOnly:true}));
  }
  async createTask(user,tenantId,b={}){
    const a=await this._taskAccess(user,tenantId);if(a.error)return a;
    const bad=v=>v!=null&&(typeof v!=='string'||v.includes('\0'));
    const {kind='task',title,note='',dueAt=null,urgent=false,assignedTo=null,conversationId=null}=b;
    if(bad(title)||!title||!title.trim()||title.trim().length>200||bad(note)||note.length>1000||!['task','call','followup'].includes(kind)||typeof urgent!=='boolean'||bad(assignedTo)||bad(conversationId))return{error:400,message:'بيانات المهمة غير صالحة'};
    let due=null;if(dueAt!=null){due=new Date(dueAt);if(Number.isNaN(due.getTime()))return{error:400,message:'موعد غير صالح'};}
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if((await c.query('select count(*)::int n from tasks where tenant_id=$1 and status=\'open\'',[tenantId])).rows[0].n>=500)return{error:409,message:'وصلت الحد الأقصى: 500 مهمة مفتوحة'};
      if(conversationId&&!(await c.query('select 1 from conversations where id=$1 and tenant_id=$2',[conversationId,tenantId])).rows[0])return{error:404,message:'المحادثة مش موجودة'};
      if(assignedTo&&!(await c.query('select 1 from memberships where tenant_id=$1 and user_id=$2',[tenantId,assignedTo])).rows[0])return{error:400,message:'العضو مش في الفريق'};
      const tid=id('tsk');await c.query('insert into tasks(id,tenant_id,kind,title,note,due_at,urgent,assigned_to,conversation_id,created_by)values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[tid,tenantId,kind,title.trim(),note,due,urgent,assignedTo,conversationId,user.id]);
      return{id:tid,internalOnly:true,externalSend:false};
    });
  }
  async updateTask(user,tenantId,tid,b={}){
    const a=await this._taskAccess(user,tenantId);if(a.error)return a;
    const {status,outcome}=b;
    if(status!=null&&!['open','done'].includes(status))return{error:400,message:'حالة غير صالحة'};
    if(outcome!=null&&(typeof outcome!=='string'||outcome.length>500||outcome.includes('\0')))return{error:400,message:'النتيجة لحد 500 حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const r=await c.query(`update tasks set status=coalesce($3,status),outcome=coalesce($4,outcome),done_at=case when coalesce($3,status)='done' then coalesce(done_at,now()) else null end where id=$1 and tenant_id=$2`,[tid,tenantId,status??null,outcome??null]);
      return r.rowCount?{ok:true}:{error:404,message:'المهمة مش موجودة'};
    });
  }
  async deleteTask(user,tenantId,tid){
    const a=await this._taskAccess(user,tenantId);if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query('delete from tasks where id=$1 and tenant_id=$2',[tid,tenantId])).rowCount?{deleted:true}:{error:404,message:'المهمة مش موجودة'});
  }
  async flagUpsetConversation(user,tenantId,conversationId){
    const a=await this._taskAccess(user,tenantId);if(a.error)return a;
    const msgs=await withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query(`select body from inbox_messages where conversation_id=$1 and tenant_id=$2 and direction='inbound' and message_origin='shopper' order by ingress_seq desc limit 5`,[conversationId,tenantId])).rows);
    if(!msgs.length)return{error:404,message:'لا رسائل واردة في هذه المحادثة'};
    const score=msgs.reduce((n,m)=>n+this._upsetScore(m.body),0);
    if(score<1)return{upset:false,score,created:false};
    const dup=await withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query("select id from tasks where tenant_id=$1 and conversation_id=$2 and urgent and status='open' limit 1",[tenantId,conversationId])).rows[0]);
    if(dup)return{upset:true,score,created:false,taskId:dup.id};
    const t=await this.createTask(user,tenantId,{kind:'followup',title:'عميل متضايق: كلّمه بسرعة',note:'اتحددت تلقائيًا من كلمات في رسايله (قاعدة بسيطة مش ذكاء اصطناعي). راجع المحادثة قبل أي رد.',urgent:true,conversationId});
    return t.error?t:{upset:true,score,created:true,taskId:t.id};
  }
  async listSegments(user,tenantId){
    const a=await this.access(user,tenantId,'orders');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const g=(await c.query(`select phone,(array_agg(customer_name order by created_at desc,id desc))[1] as name,count(*)::int n,max(created_at) last,count(*) filter (where status='canceled')::int canceled,count(*) filter (where status='new')::int pending from orders group by phone`)).rows;
      const day=86400000,now=Date.now();
      const defs=[
        ['new','عملاء جدد (أوردر واحد)',x=>x.n===1],
        ['repeat','عملاء متكررين (2 أوردر أو أكتر)',x=>x.n>=2],
        ['inactive','مختفيين 30 يوم أو أكتر',x=>now-new Date(x.last).getTime()>=30*day],
        ['canceled','عندهم أوردر ملغي',x=>x.canceled>0],
        ['pending','أوردر مستني التأكيد',x=>x.pending>0]];
      return{segments:defs.map(([key,label,f])=>{const m=g.filter(f);return{key,label,count:m.length,sample:m.slice(0,20).map(x=>({phone:x.phone,name:x.name}))};}),internalOnly:true,externalSend:false,note:'شرائح محسوبة من الأوردرات المسجلة. مفيش إرسال حملات.'};
    });
  }
  async lockConversation(user,tenantId,conversationId,{release=false}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    if(typeof conversationId!=='string'||!conversationId||conversationId.length>100)return{error:400,message:'معرّف غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select 1 from conversations where id=$1 and tenant_id=$2',[conversationId,tenantId])).rows[0])return{error:404,message:'المحادثة مش موجودة'};
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['convlock:'+tenantId+':'+conversationId]);
      const cur=(await c.query('select user_id, holder_label, expires_at from conversation_locks where tenant_id=$1 and conversation_id=$2',[tenantId,conversationId])).rows[0];
      const live=cur&&new Date(cur.expires_at).getTime()>Date.now();
      if(release){if(cur&&cur.user_id===user.id)await c.query('delete from conversation_locks where tenant_id=$1 and conversation_id=$2',[tenantId,conversationId]);return{released:true};}
      if(live&&cur.user_id!==user.id)return{error:409,message:'فيه حد تاني بيرد على المحادثة دي',heldBy:cur.holder_label||'عضو في الفريق',expiresAt:cur.expires_at};
      const label=String(user.name||user.email||'').slice(0,60);
      await c.query('insert into conversation_locks(tenant_id,conversation_id,user_id,holder_label,expires_at)values($1,$2,$3,$4,now()+interval \'2 minutes\') on conflict(tenant_id,conversation_id) do update set user_id=excluded.user_id,holder_label=excluded.holder_label,expires_at=excluded.expires_at',[tenantId,conversationId,user.id,label]);
      return{locked:true,mine:true,expiresInSeconds:120,advisory:true};
    });
  }
  async listConversationLocks(user,tenantId){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const r=await c.query('select conversation_id, user_id, holder_label from conversation_locks where tenant_id=$1 and expires_at>now()',[tenantId]);return{locks:r.rows.map(x=>({conversationId:x.conversation_id,mine:x.user_id===user.id,heldBy:x.user_id===user.id?null:(x.holder_label||'عضو في الفريق')}))};});
  }
  // ---- OneNest storefront (default off, owner-controlled) ----
  async getStoreSettings(user,tenantId){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const r=(await c.query('select slug,enabled,title from store_settings where tenant_id=$1',[tenantId])).rows[0];const b=(await c.query('select phone from store_blocked_phones where tenant_id=$1 order by created_at desc limit 200',[tenantId])).rows.map(x=>x.phone);return{store:r?{slug:r.slug,enabled:r.enabled,title:r.title,path:'/s/'+r.slug}:null,blocked:b,note:'المتجر مقفول افتراضيًا. الطلبات بتوصل كمسودات (مش مؤكدة) والمخزون مبيقلّش غير لما تأكد.'};});
  }
  async putStoreSettings(user,tenantId,{slug,enabled,title=''}={}){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    if(a.role!=='owner')return{error:403,message:'للمالك فقط'};
    if(typeof enabled!=='boolean'||typeof slug!=='string'||!/^[a-z0-9][a-z0-9-]{2,29}$/.test(slug)||typeof title!=='string'||title.length>80||title.includes('\0'))return{error:400,message:'الرابط: حروف إنجليزية صغيرة وأرقام وشرطة (3 إلى 30)، والعنوان لحد 80 حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const cur=(await c.query('select channel_id from store_settings where tenant_id=$1',[tenantId])).rows[0];
      const taken=(await c.query('select tenant_id from store_settings where slug=$1',[slug])).rows[0];
      if(taken&&taken.tenant_id!==tenantId)return{error:409,message:'الرابط ده مستخدم'};
      let ch=cur&&cur.channel_id;
      if(!ch){ch=id('chn');await c.query(`insert into tenant_channels (id, tenant_id, name, kind, secret_hash) values ($1,$2,'متجر OneNest','local-simulation', encode(digest($3,'sha256'),'hex'))`,[ch,tenantId,randomBytes(24).toString('hex')]);}
      await c.query('insert into store_settings(tenant_id,slug,enabled,channel_id,title)values($1,$2,$3,$4,$5) on conflict(tenant_id) do update set slug=excluded.slug,enabled=excluded.enabled,title=excluded.title,updated_at=now()',[tenantId,slug,enabled,ch,title.trim()]);
      return{store:{slug,enabled,title:title.trim(),path:'/s/'+slug},localOnly:true};
    });
  }
  async addStoreBlocked(user,tenantId,{phone}={}){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    const p=normalizePhone(phone);if(!isValidEgyptianMobile(p))return{error:400,message:'رقم هاتف مصري غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{if((await c.query('select count(*)::int n from store_blocked_phones where tenant_id=$1',[tenantId])).rows[0].n>=500)return{error:409,message:'وصلت الحد الأقصى: 500 رقم'};await c.query('insert into store_blocked_phones(tenant_id,phone)values($1,$2) on conflict do nothing',[tenantId,p]);return{blocked:p};});
  }
  async removeStoreBlocked(user,tenantId,phone){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    const p=normalizePhone(phone);
    return withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query('delete from store_blocked_phones where tenant_id=$1 and phone=$2',[tenantId,p])).rowCount?{removed:true}:{error:404,message:'الرقم مش موجود'});
  }
  async storeCatalogPublic(slug){
    if(typeof slug!=='string'||!/^[a-z0-9][a-z0-9-]{2,29}$/.test(slug))return{error:404,message:'غير موجود'};
    const st=(await this.auth.query('select store_resolve($1) as r',[slug])).rows[0].r;if(!st)return{error:404,message:'غير موجود'};
    const items=(await this.auth.query('select store_catalog($1) as r',[slug])).rows[0].r||[];
    return{title:st.title,products:items,governorates:Object.keys(SHIPPING_TABLE),payment:'cod',demo:true};
  }
  async storeOrderPublic(slug,b={}){
    if(typeof slug!=='string'||!/^[a-z0-9][a-z0-9-]{2,29}$/.test(slug))return{error:404,message:'غير موجود'};
    if(!b||typeof b!=='object'||Array.isArray(b))return{error:400,message:'بيانات غير صالحة'};
    if(b.website!=null&&b.website!=='')return{ok:true,status:'received'}; // honeypot: silent drop
    const st=(await this.auth.query('select store_resolve($1) as r',[slug])).rows[0].r;if(!st)return{error:404,message:'غير موجود'};
    const {productId,qty,customerName,phone,governorate,addressDetails,landmark,notes}=b;
    if(typeof productId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(productId))return{error:400,message:'المنتج مطلوب'};
    if(!Number.isInteger(qty)||qty<1||qty>10)return{error:400,message:'الكمية من 1 لـ 10'};
    if(typeof customerName!=='string'||!customerName.trim()||customerName.trim().length>80)return{error:400,message:'الاسم مطلوب (لحد 80 حرف)'};
    if(typeof governorate!=='string'||typeof addressDetails!=='string')return{error:400,message:'المحافظة والعنوان مطلوبين'};
    for(const v of [customerName,phone,governorate,addressDetails,landmark,notes])if(v!=null&&(typeof v!=='string'||v.includes('\0')))return{error:400,message:'نص غير مدعوم'};
    if(!Object.keys(SHIPPING_TABLE).includes(governorate.trim()))return{error:400,message:'اختار المحافظة من القائمة'};
    const phoneNorm=normalizePhone(phone);if(!isValidEgyptianMobile(phoneNorm))return{error:400,message:'رقم هاتف مصري غير صالح — الصيغة 01xxxxxxxxx'};
    const chk=(await this.auth.query('select store_phone_check($1,$2) as r',[st.tenantId,phoneNorm])).rows[0].r;
    if(chk.blocked)return{ok:true,status:'received'}; // blocked numbers get no signal
    if(chk.recent>=3)return{error:429,message:'طلبات كتير من نفس الرقم النهارده. كلّم المتجر مباشرة.'};
    const bucket=Math.floor(Date.now()/600000);
    const eventId='store-'+createHash('sha256').update([slug,phoneNorm,productId,qty,bucket].join('|')).digest('hex').slice(0,40);
    const out=await this.channelInboundInternal(st.tenantId,st.channelId,{type:'order',eventId,productId,qty,customerName:customerName.trim(),phone:phoneNorm,governorate:governorate.trim(),addressDetails:addressDetails.trim(),landmark:landmark?String(landmark).trim().slice(0,200):undefined,notes:notes?String(notes).trim().slice(0,300):undefined,paymentMethod:'cod',sender:'st_'+createHash('sha256').update(phoneNorm).digest('hex').slice(0,24)});
    if(out.error){const m=out.error===409?'المنتج مش متاح بالكمية دي دلوقتي':(out.error===429?'المتجر مشغول. جرّب بعد شوية.':(out.error<500?out.message:'حصلت مشكلة. جرّب تاني.'));return{error:out.error<500?out.error:500,message:m};}
    return{ok:true,status:'received',duplicate:!!out.duplicate,message:'وصلنا طلبك. المتجر هيتصل بيك يأكد الأوردر. الدفع عند الاستلام.'};
  }
  async listNabihLessons(user,tenantId){
    const a=await this.access(user,tenantId,'assistant');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>({lessons:(await c.query('select id, question, answer from nabih_lessons where tenant_id=$1 order by created_at,id',[tenantId])).rows}));
  }
  async addNabihLesson(user,tenantId,{question,answer}={}){
    const a=await this.access(user,tenantId,'assistant');if(a.error)return a;
    const bad=v=>typeof v!=='string'||v.includes('\0');
    if(bad(question)||bad(answer)||!question.trim()||!answer.trim()||question.trim().length>300||answer.trim().length>1000)return{error:400,message:'السؤال لحد 300 حرف والإجابة لحد 1000'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if((await c.query('select count(*)::int n from nabih_lessons where tenant_id=$1',[tenantId])).rows[0].n>=100)return{error:409,message:'وصلت الحد الأقصى: 100 درس'};
      const lid=id('les');await c.query('insert into nabih_lessons(id,tenant_id,question,answer)values($1,$2,$3,$4)',[lid,tenantId,question.trim(),answer.trim()]);
      return{id:lid,question:question.trim(),answer:answer.trim(),internalOnly:true,externalSend:false};
    });
  }
  async deleteNabihLesson(user,tenantId,lid){
    const a=await this.access(user,tenantId,'assistant');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>(await c.query('delete from nabih_lessons where id=$1 and tenant_id=$2',[lid,tenantId])).rowCount?{deleted:true}:{error:404,message:'الدرس مش موجود'});
  }
  async listAssignees(user,tenantId){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    const rows=(await withCtx(this.app,this.tc(user,tenantId),c=>c.query('select user_id, role, sections from memberships where tenant_id=$1',[tenantId]))).rows.filter(r=>r.role==='owner'||(r.sections||[]).includes('inbox'));
    const ids=rows.map(r=>r.user_id);if(!ids.length)return{assignees:[]};
    const u=(await this.auth.query('select id, email, name from users where id = any($1::text[])',[ids])).rows;
    const by=new Map(u.map(x=>[x.id,x]));
    return{assignees:rows.filter(r=>by.has(r.user_id)).map(r=>({userId:r.user_id,role:r.role,label:by.get(r.user_id).name||by.get(r.user_id).email}))};
  }
  async assignConversation(user,tenantId,conversationId,{assignedTo}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    if(assignedTo!==null&&(typeof assignedTo!=='string'||!assignedTo||assignedTo.length>100||assignedTo.includes('\0')))return{error:400,message:'عضو غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select id from conversations where id=$1 and tenant_id=$2 for update',[conversationId,tenantId])).rowCount)return{error:404,message:'محادثة غير موجودة'};
      if(assignedTo!==null){const m=(await c.query('select role, sections from memberships where tenant_id=$1 and user_id=$2',[tenantId,assignedTo])).rows[0];
        if(!m||(m.role!=='owner'&&!(m.sections||[]).includes('inbox')))return{error:400,message:'العضو ده مش عنده صلاحية المحادثة'};}
      await c.query('update conversations set assigned_to=$1 where id=$2 and tenant_id=$3',[assignedTo,conversationId,tenantId]);
      return{assignedTo,externalSend:false};
    });
  }
  async listQuickReplies(user,tenantId){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>({quickReplies:(await c.query('select id, title, body from quick_replies where tenant_id=$1 order by created_at,id',[tenantId])).rows}));
  }
  async addQuickReply(user,tenantId,{title,body}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    const bad=v=>typeof v!=='string'||v.includes('\0');
    if(bad(title)||bad(body)||!title.trim()||!body.trim()||title.trim().length>60||body.trim().length>1000)return{error:400,message:'العنوان من 1 لـ 60 حرف والنص من 1 لـ 1000'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if((await c.query('select count(*)::int n from quick_replies where tenant_id=$1',[tenantId])).rows[0].n>=30)return{error:409,message:'وصلت الحد الأقصى: 30 رد سريع'};
      const qid=id('qr');await c.query('insert into quick_replies(id,tenant_id,title,body)values($1,$2,$3,$4)',[qid,tenantId,title.trim(),body.trim()]);
      return{id:qid,title:title.trim(),body:body.trim(),externalSend:false};
    });
  }
  async deleteQuickReply(user,tenantId,qid){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const r=await c.query('delete from quick_replies where id=$1 and tenant_id=$2',[qid,tenantId]);
      return r.rowCount?{deleted:true}:{error:404,message:'الرد مش موجود'};
    });
  }
  async getCodCheck(user,tenantId,orderId){
    const a=await this.access(user,tenantId,'orders');if(a.error)return a;
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select 1 from orders where id=$1 and tenant_id=$2',[orderId,tenantId])).rowCount)return{error:404,message:'أوردر غير موجود'};
      const r=(await c.query('select phone_ok, address_ok, price_ok, time_ok, updated_at from order_cod_checks where order_id=$1 and tenant_id=$2',[orderId,tenantId])).rows[0]||{};
      const ch={phone:!!r.phone_ok,address:!!r.address_ok,price:!!r.price_ok,time:!!r.time_ok};
      return{codCheck:{...ch,complete:Object.values(ch).every(Boolean),updatedAt:r.updated_at||null}};
    });
  }
  async setCodCheck(user,tenantId,orderId,body={}){
    const a=await this.access(user,tenantId,'orders');if(a.error)return a;
    const keys=['phone','address','price','time'];
    if(!body||typeof body!=='object'||keys.some(k=>typeof body[k]!=='boolean'))return{error:400,message:'كل خانات القايمة لازم تكون صح أو غلط'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select 1 from orders where id=$1 and tenant_id=$2 for update',[orderId,tenantId])).rowCount)return{error:404,message:'أوردر غير موجود'};
      await c.query(`insert into order_cod_checks(order_id,tenant_id,phone_ok,address_ok,price_ok,time_ok)values($1,$2,$3,$4,$5,$6)
        on conflict (order_id) do update set phone_ok=$3,address_ok=$4,price_ok=$5,time_ok=$6,updated_at=now()`,[orderId,tenantId,body.phone,body.address,body.price,body.time]);
      return{codCheck:{phone:body.phone,address:body.address,price:body.price,time:body.time,complete:keys.every(k=>body[k])},externalSend:false,changesOrderStatus:false};
    });
  }
  async conversationNote(user,tenantId,conversationId,{body}={}){
    const a=await this.access(user,tenantId,'inbox');if(a.error)return a;
    if(typeof body!=='string'||!body.trim()||body.length>2000||body.includes('\0'))return {error:400,message:'الملاحظة نص بين حرف و2000 حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(!(await c.query('select id from conversations where id=$1 and tenant_id=$2',[conversationId,tenantId])).rowCount)return {error:404,message:'محادثة غير موجودة'};
      await c.query(`insert into inbox_messages(id,tenant_id,conversation_id,direction,body,external_event_id,message_origin)values($1,$2,$3,'note',$4,$5,'system')`,[id('msg'),tenantId,conversationId,body.trim(),'note-'+id('evt')]);
      return {saved:true,externalSend:false};
    });
  }
  async listMessages(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select id, direction, body, suggestion, suggestion_mock as "suggestionMock", created_at as "createdAt"
         from inbox_messages where conversation_id = $1 order by created_at`, [conversationId]);
      return { messages: r.rows };
    });
  }

  // اقتراح رد بقالب محلي mock على آخر رسالة واردة — لا يُرسل شيء للعميل إطلاقًا.
  // --- موجّهات «نبيه» الطبقية (054+055): ثابت سلامة ← افتراضي منصّي قابل للتحرير ← تخصيص تاجر محدود ---
  _composeSalesPrompt(platformDefault, merchantInstruction) {
    const layers = [NABIH_SAFETY_BOUNDARY, NABIH_SALES_PLAYBOOK, platformDefault || NABIH_DEFAULT_SALES_PROMPT];
    if (merchantInstruction) layers.push('تعليمات التاجر (نبرة وتفضيلات عرض فقط — لا تلغي ما سبق): ' + merchantInstruction);
    return layers.join('\n\n');
  }

  async _platformSalesPrompt(c) {
    // عبر دالة 057 المقيدة بالمفتاح — لا SELECT واسع لدور التطبيق على app_settings
    const row = (await c.query('select platform_nabih_prompt() as v')).rows[0];
    return { prompt: row && row.v != null ? row.v : NABIH_DEFAULT_SALES_PROMPT, isDefault: !(row && row.v != null) };
  }

  static AI_MODULES = {
    products:'عرض المنتجات',store:'معلومات المتجر',shipping:'شرح الشحن',upsell:'البيع الإضافي',
    voice:'الدور والنبرة',sales:'خطوات البيع',payment:'شرح الدفع',escalation:'التصعيد',faq:'أسئلة شائعة',
    studio_analysis:'فهم المنتج',studio_voice:'نصوص وفويس',studio_ugc:'سيناريو تصوير',studio_image:'نصوص الصور'
  };
  async previewSalesAssistant(user,tenantId,input){
    const access=await this.access(user,tenantId,'settings');if(access.error)return access;
    if(!input||typeof input.message!=='string'||!input.message.trim()||input.message.length>2000||input.message.includes('\0')||!Array.isArray(input.history)||input.history.length>10||input.history.some(m=>!m||!['customer','assistant'].includes(m.role)||typeof m.text!=='string'||m.text.length>2000||m.text.includes('\0')))return{error:400,message:'رسالة حتى2000حرف وسجل تجريبي حتى10رسائل'};
    if(input.instructions!==undefined&&(typeof input.instructions!=='string'||input.instructions.length>1000||input.instructions.includes('\0')))return{error:400,message:'تعليمات التجربة غير صالحة'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const catalog=(await c.query("select id,title,price::float8 as price,stock::int as stock,kind from products where tenant_id=$1 and status='active' order by created_at desc limit 50",[tenantId])).rows;
      const instruction=(typeof input.instructions==='string'&&input.instructions.trim())?input.instructions.trim():await this._merchantContextInstruction(c,tenantId,'inbox'),platform=await this._platformSalesPrompt(c),systemPrompt=this._composeSalesPrompt(platform.prompt,instruction);
      // Deliberately never consult getAiProvider: even live configuration cannot send this trial anywhere.
      const provider=new MockArabicProvider(),message=minimizeMessage(input.message.trim()),history=input.history.map(m=>({role:m.role,text:minimizeMessage(m.text)}));
      const result=await provider.generateReply({customerMessage:message,products:catalog,history,systemPrompt});
      return{reply:result.text,mock:true,localOnly:true,persisted:false,creditsCharged:0,providerCalls:false,externalSend:false,settingsSource:'saved',contextApplied:!!instruction,historyLimit:10,note:'قالب حتمي محلي. التعليمات تُمرر كسياق، لكنها لا تثبت فهمًا أو امتثالًا من نموذج. لا إرسال ولا حفظ للمحادثة ولا أوردر.'};
    });
  }
  async aiModules(user,tenantId,module=null,body=null){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    if(module!==null&&!Object.hasOwn(Repo.AI_MODULES,module))return {error:400,message:'قسم إعدادات غير مدعوم'};
    if(body!==null&&(module===null||!body||typeof body.instruction!=='string'||body.instruction.length>2000||body.instruction.includes('\0')))return {error:400,message:'التعليمات نص بحد أقصى 2000 حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(body!==null)await c.query(`insert into tenant_ai_modules(tenant_id,module,instruction)values($1,$2,$3) on conflict(tenant_id,module)do update set instruction=excluded.instruction,updated_at=now()`,[tenantId,module,body.instruction.trim()]);
      const rows=(await c.query('select module,instruction,updated_at as "updatedAt" from tenant_ai_modules where tenant_id=$1',[tenantId])).rows;
      const modules=Object.entries(Repo.AI_MODULES).map(([key,label])=>({key,label,instruction:rows.find(r=>r.module===key)?.instruction||'',updatedAt:rows.find(r=>r.module===key)?.updatedAt||null,appliesTo:key.startsWith('studio_')?'saved_only':'reply_drafts'}));
      return {modules,providerMode:'local_mock',executionEnabled:false};
    });
  }
  async _salesModuleInstruction(c,tenantId){
    const rows=(await c.query("select module,instruction from tenant_ai_modules where tenant_id=$1 and module not like 'studio_%' order by module",[tenantId])).rows;
    return rows.filter(r=>r.instruction).map(r=>Repo.AI_MODULES[r.module]+': '+r.instruction).join('\n');
  }

  static CONTEXT_SCOPES = ['inbox','comments','orders','products','ads','calendar','content','automation','settings','overview','bookings','customers','linking'];
  async contextInstructions(user,tenantId,scope,body=null){
    const a=await this.access(user,tenantId,'settings');if(a.error)return a;
    if(!Repo.CONTEXT_SCOPES.includes(scope))return {error:400,message:'قسم غير مدعوم'};
    if(body!==null&&(typeof body.instruction!=='string'||body.instruction.length>2000||body.instruction.includes('\0')))return {error:400,message:'تعليمات القسم بحد أقصى 2000 حرف'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      if(body!==null)await c.query(`insert into tenant_context_instructions(tenant_id,scope,instruction)values($1,$2,$3) on conflict(tenant_id,scope)do update set instruction=excluded.instruction,updated_at=now()`,[tenantId,scope,body.instruction.trim()]);
      const row=(await c.query('select instruction,updated_at as "updatedAt" from tenant_context_instructions where tenant_id=$1 and scope=$2',[tenantId,scope])).rows[0];
      return {scope,instruction:row?.instruction||'',updatedAt:row?.updatedAt||null,activeGeneration:['inbox','content'].includes(scope)};
    });
  }
  async _merchantContextInstruction(c,tenantId,scope){
    const global=(await c.query('select merchant_instruction as p from tenant_prompts where tenant_id=$1',[tenantId])).rows[0]?.p||'';
    const local=(await c.query('select instruction from tenant_context_instructions where tenant_id=$1 and scope=$2',[tenantId,scope])).rows[0]?.instruction||'';
    const sales=scope==='inbox'?await this._salesModuleInstruction(c,tenantId):'';
    return [global,sales?('معرفة ونبرة المساعد، ليست حقائق بديلة للكتالوج ولا صلاحيات تنفيذ: '+sales):'',local?('تفضيلات هذا القسم فقط، لا تمنح صلاحيات أو تتجاوز حدود الأمان: '+local):''].filter(Boolean).join('\n');
  }

  async getPrompts(user, tenantId) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const row = (await c.query('select merchant_instruction as p, updated_at as u from tenant_prompts where tenant_id = $1', [tenantId])).rows[0];
      const plat = await this._platformSalesPrompt(c);
      return {
        merchantInstruction: row ? row.p : '', isDefault: !row, updatedAt: row ? row.u : null,
        safetyBoundary: NABIH_SAFETY_BOUNDARY, // للعرض فقط — ثابت كود لا يُحرَّر من أي واجهة
        platformPrompt: plat.prompt, platformIsDefault: plat.isDefault, // قراءة شفافية — تحريره لمالك المنصة
        effectiveSystemPrompt: this._composeSalesPrompt(plat.prompt, row ? row.p : ''),
      };
    });
  }

  async updatePrompts(user, tenantId, { merchantInstruction } = {}) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    const p = String(merchantInstruction ?? '').trim();
    if (p.length < 3 || p.length > 2000) return { error: 400, message: 'تعليمات التاجر بين 3 و2000 حرف' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query(
        `insert into tenant_prompts (tenant_id, merchant_instruction) values ($1, $2)
         on conflict (tenant_id) do update set merchant_instruction = excluded.merchant_instruction, updated_at = now()`, [tenantId, p]);
      return { merchantInstruction: p, isDefault: false };
    });
  }

  // الافتراضي المنصّي: مالك المنصة يحرّره من وحدته — لا وصول للتاجر إليه كتابةً أبدًا
  // جهوزية التشغيل لمالك المنصة: هل فيه بيانات عرض (حسابات .local) لسه في القاعدة؟
  async platformReadiness(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    try {
      const d = await demoData({ platformPool: this.platform });
      return { demoData: { present: d.total > 0, users: d.users, tenants: d.tenants }, realMode: process.env.NODE_ENV === 'production' };
    } catch (e) {
      return { error: 500, message: 'مش قادر أقرأ بيانات العرض دلوقتي' };
    }
  }

  async getPlatformPrompt(user) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    return withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) => {
      const plat = await this._platformSalesPrompt(c);
      return { salesPrompt: plat.prompt, isDefault: plat.isDefault, safetyBoundary: NABIH_SAFETY_BOUNDARY };
    });
  }

  async updatePlatformPrompt(user, { salesPrompt } = {}) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const p = String(salesPrompt ?? '').trim();
    if (p.length < 20 || p.length > 4000) return { error: 400, message: 'الموجّه المنصّي بين 20 و4000 حرف' };
    return withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) => {
      await c.query(
        `insert into app_settings (key, value) values ('nabih_sales_prompt', $1)
         on conflict (key) do update set value = excluded.value`, [p]);
      return { salesPrompt: p, isDefault: false };
    });
  }

  // تهيئة التاجر (060): خطوات مشتقة من البيانات الفعلية + تأكيدان صريحان مسجلان.
  // المشتق لا يقبل تأكيدًا يدويًا — التأكيد لا يزوّر واقعًا. الإكمال إرشاد فقط ولا يبوّب ميزة.
  static ONBOARD_CONFIRMABLE = ['store_profile', 'quotes_boundary'];

  async getOnboarding(user, tenantId) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // بيانات التحويل عبر الدالة المحددة — دور التطبيق بلا SELECT مباشر على جدولها (043)
      const d = (await c.query(`
        select
          exists(select 1 from products p where p.tenant_id = current_setting('app.tenant_id')) as has_product,
          exists(select 1 from products p where p.tenant_id = current_setting('app.tenant_id') and p.low_stock_threshold is not null) as has_threshold,
          exists(select 1 from tenant_prompts tp where tp.tenant_id = current_setting('app.tenant_id')) as has_prompt,
          exists(select 1 from json_each_text(coalesce(get_payment_instructions(), '{}'::json)) pi
                 where pi.key in ('vodafoneCashNumber','instapayAddress','cashNote')
                   and nullif(btrim(pi.value), '') is not null) as has_pay,
          exists(select 1 from tenant_channels tc where tc.tenant_id = current_setting('app.tenant_id') and tc.status = 'active') as has_channel`, [])).rows[0];
      const ob = (await c.query('select confirmations, dismissed_at from tenant_onboarding where tenant_id = $1', [tenantId])).rows[0];
      const conf = ob?.confirmations || {};
      const steps = [
        { key: 'store_profile', kind: 'confirm', done: !!conf.store_profile },
        { key: 'first_product', kind: 'derived', done: d.has_product },
        { key: 'stock_alert', kind: 'derived', done: d.has_threshold },
        { key: 'nabih_prompt', kind: 'derived', done: d.has_prompt },
        { key: 'payment_instructions', kind: 'derived', done: d.has_pay },
        { key: 'channel_link', kind: 'derived', done: d.has_channel },
        { key: 'quotes_boundary', kind: 'confirm', done: !!conf.quotes_boundary },
      ];
      const doneCount = steps.filter((s) => s.done).length;
      return { steps, doneCount, total: steps.length, complete: doneCount === steps.length, dismissed: !!ob?.dismissed_at,
        canManage: m.role === 'owner' || m.sections.includes('settings') };
    });
  }

  async confirmOnboardingStep(user, tenantId, { step, done } = {}) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    if (!Repo.ONBOARD_CONFIRMABLE.includes(step)) return { error: 400, message: 'خطوة غير قابلة للتأكيد اليدوي — الخطوات المشتقة تتم بالفعل لا بالتأشير' };
    if (typeof done !== 'boolean') return { error: 400, message: 'الحالة قيمة منطقية صريحة' };
    await withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query(
        `insert into tenant_onboarding (tenant_id, confirmations) values ($1, '{}'::jsonb)
         on conflict (tenant_id) do nothing`, [tenantId]);
      if (done) {
        await c.query(
          `update tenant_onboarding set confirmations = confirmations || jsonb_build_object($2::text, to_jsonb(now())), updated_at = now() where tenant_id = $1`, [tenantId, step]);
      } else {
        await c.query(
          `update tenant_onboarding set confirmations = confirmations - $2, updated_at = now() where tenant_id = $1`, [tenantId, step]);
      }
    });
    return this.getOnboarding(user, tenantId);
  }

  async dismissOnboarding(user, tenantId) {
    // Dismissal changes the tenant-wide banner, so require settings like confirmations.
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query(
        `insert into tenant_onboarding (tenant_id, dismissed_at) values ($1, now())
         on conflict (tenant_id) do update set dismissed_at = coalesce(tenant_onboarding.dismissed_at, now()), updated_at = now()`, [tenantId]);
      return { dismissed: true };
    });
  }

  _guardReplyDraft(provider, suggestion, catalog) {
    // Mock is an explicit local template; real-capable reply drafts share the
    // existing heuristic guard. No claim of semantic factuality or authorization.
    if (provider.isMock === true) return null;
    const text = suggestion && suggestion.text;
    const scope = catalog.filter(p => p.title && typeof text === 'string' && text.includes(p.title));
    const guard = draftCheck(text, { prices: scope.map(p => p.price),
      stocks: scope.filter(p => p.kind !== 'service').map(p => p.stock),
      limit: 2000, paymentMethods: [] });
    if (guard) return { error: 409, code: 'draft_rejected', guardResult: guard,
      message: 'لم يُحفظ الرد: يحتاج مراجعة حقائق المتجر أو يحتوي معلومات غير موثقة' };
    suggestion.requiresMerchantReview = true;
    suggestion.heuristicChecksOnly = true;
    return null;
  }

  async _ambiguousCatalogMessage(c, tenantId, body) {
    // Match BEFORE display limits or goods/service filtering. No catalog content
    // is sent to a provider here; only the bounded count is returned.
    const r = await c.query(`select count(*)::int as n from (
      select 1 from products where tenant_id=$1 and status='active'
        and title<>'' and strpos($2,title)>0 limit 2
    ) matches`, [tenantId,String(body || '')]);
    return r.rows[0].n > 1;
  }

  async suggestReply(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const last = await c.query(
        `select m.id, m.body, cv.customer_name as "customerName" from inbox_messages m
         join conversations cv on cv.id = m.conversation_id
         where m.conversation_id = $1 and m.direction = 'inbound'
         and m.message_origin='shopper'
         order by m.ingress_seq desc limit 1`, [conversationId]);
      if (!last.rows[0]) return { error: 404, message: 'لا رسائل واردة في هذه المحادثة' };
      const prods = await c.query(
        `select title, price::float8 as price, stock, kind, count(*) over(partition by title)::int as "titleCount" from products where tenant_id = $1 and status = 'active' order by created_at desc limit 20`, [tenantId]);
      const promptRow = ({p:await this._merchantContextInstruction(c,tenantId,'inbox')});
      const plat = await this._platformSalesPrompt(c);
      const provider = getAiProvider();
      const history = (await c.query(
        `select direction, body from inbox_messages where conversation_id = $1
         and message_origin='shopper'
         order by ingress_seq desc limit 10`, [conversationId])).rows.reverse();
      if (await this._ambiguousCatalogMessage(c, tenantId, last.rows[0].body)) {
        const suggestion = {text:CATALOG_CLARIFICATION,mock:true,clarificationRequired:true};
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2',[suggestion.text,last.rows[0].id]);
        return {suggestion};
      }
      const lesson = await this._matchNabihLesson(c, tenantId, last.rows[0].body);
      if (lesson) {
        const suggestion = { text: lesson.answer, mock: true, fromLesson: true, lessonId: lesson.id, sendsAutomatically: false };
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2', [suggestion.text, last.rows[0].id]);
        return { suggestion };
      }
      const suggestion = await provider.generateReply({
        history, customerMessage: last.rows[0].body, products: prods.rows, customerName: last.rows[0].customerName,
        systemPrompt: this._composeSalesPrompt(plat.prompt, promptRow ? promptRow.p : '') });
      const rejected = this._guardReplyDraft(provider, suggestion, prods.rows);
      if (rejected) return rejected;
      await c.query('update inbox_messages set suggestion = $1, suggestion_mock = $2 where id = $3', [suggestion.text, provider.isMock === true, last.rows[0].id]);
      return { suggestion };
    });
  }

  // --- تنسيق الاستدلال (P1، جولة 121): رسالة واردة ← فعل منظم مُتحقق (مسودة داخلية) ---
  // يشحن assistant-reply بمفتاح حتمي لكل رسالة زناد (تكرار نفس الرسالة = إعادة تشغيل
  // بلا خصم مضاعف)، يقلّم نص العميل قبل المزود، يتحقق عقد الفعل ويربطه بالكتالوج،
  // وفشل الحارس يسجل escalate بلا نص. فشل المزود/العقد بعد الخصم يسترد كاملًا
  // (نفس نمط generateCaption). لا يرسل ولا يخصم مخزونًا ولا ينشئ أوردرًا/حجزًا.
  async runConversationInference(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    const last = await withCtx(this.app, this.tc(user, tenantId), async (c) => (await c.query(
      `select m.id, m.body, cv.customer_name as "customerName" from inbox_messages m
       join conversations cv on cv.id = m.conversation_id
       where m.conversation_id = $1 and m.direction = 'inbound'
         and m.message_origin='shopper'
         order by m.ingress_seq desc limit 1`, [conversationId])).rows[0]);
    if (!last) return { error: 404, message: 'لا رسائل واردة في هذه المحادثة' };
    const idempotencyKey = `infer:${conversationId}:${last.id}`;
    const payloadHash = cryptoHash(JSON.stringify({ conversationId, trigger: last.id }));
    const charge = await this.deduct(user, tenantId, { actionKey: 'assistant-reply', idempotencyKey, payloadHash, operation: { kind: 'assistant-reply' } });
    if (charge.error) return charge;
    if (charge.duplicate) {
      const op = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        (await c.query('select status, result from operations where tenant_id=$1 and idempotency_key=$2', [tenantId, idempotencyKey])).rows[0]);
      if (op && op.status === 'completed' && op.result)
        return { run: op.result.run, balance: charge.balance, replayed: true };
      if (op && op.status === 'charged')
        return { error: 409, message: 'عملية سابقة بنفس المفتاح لم تكتمل (انقطاع محتمل) — تُسوّى يدويًا قبل إعادة المحاولة' };
      return { balance: charge.balance, duplicate: true, note: 'نفس مفتاح العملية — لا خصم مضاعف ولا استدلال جديد' };
    }
    try {
      const out = await withCtx(this.app, this.tc(user, tenantId), async (c) => {
        const history = (await c.query(
          `select direction, body from inbox_messages where conversation_id = $1
           and message_origin='shopper'
           order by ingress_seq desc limit 10`, [conversationId])).rows.reverse();
        const catalog = (await c.query(
          `select id, title, price::float8 as price, stock::int as stock, kind, count(*) over(partition by title)::int as "titleCount" from products where tenant_id = $1 and status = 'active' order by created_at desc limit 50`, [tenantId])).rows;
        const promptRow = ({p:await this._merchantContextInstruction(c,tenantId,'inbox')});
        const plat = await this._platformSalesPrompt(c);
        const provider = getAiProvider();
        const systemPrompt = this._composeSalesPrompt(plat.prompt, promptRow ? promptRow.p : '');
        const contextUser = assembleSalesContext({ history, catalog, customerName: last.customerName });
        const r = await this._ambiguousCatalogMessage(c, tenantId, last.body)
          ? {action:'reply',replyText:CATALOG_CLARIFICATION,payload:{},guardResult:null}
          : await orchestrateSalesReply({
          provider, systemPrompt, contextUser, catalog,
          customerMessage: minimizeMessage(last.body), customerName: last.customerName });
        const runId = id('inf');
        await c.query(
          `insert into inference_runs (id, tenant_id, conversation_id, trigger_message_id, provider, is_mock, action, reply_text, action_payload, guard_result, idempotency_key)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [runId, tenantId, conversationId, last.id, provider.name, provider.isMock === true, r.action, r.replyText, JSON.stringify(r.payload), r.guardResult, idempotencyKey]);
        const run = { id: runId, action: r.action, replyText: r.replyText, payload: r.payload, guardResult: r.guardResult, mock: provider.isMock === true, provider: provider.name, triggerMessageId: last.id, conversationId };
        // إكمال محروس بنفس نمط الكابشن: النتيجة تُهمل إن سوّيت العملية بالاسترداد أثناء الاستدلال
        const done = (await c.query('select complete_operation($1,$2,$3) as ok',
          [tenantId, idempotencyKey, JSON.stringify({ run })])).rows[0].ok;
        if (!done) {
          // سوّاها المطابق بالاسترداد أثناء التوليد: السجل يبقى للتدقيق موسومًا «غير
          // قابل للتسليم» وبلا نص — لا مسودة معروضة قالت العملية إنها أُهملت (مراجعة 121)
          await c.query('update inference_runs set deliverable = false, reply_text = null where id = $1 and tenant_id = $2', [runId, tenantId]);
          return { settled: true };
        }
        return { run };
      });
      if (out.settled)
        return { error: 409, message: 'سُوّيت العملية بالاسترداد أثناء الاستدلال — أُهملت النتيجة المتأخرة ولم تُسلَّم مسودة بلا خصم' };
      return { run: out.run, balance: charge.balance };
    } catch (e) {
      try {
        const back = await this.refund(tenantId, { idempotencyKey: refundKey(idempotencyKey), refundOf: idempotencyKey }, null, user ? { userId: user.id, tenantSig: user.sigTenant === tenantId ? user.tenantSig : null, sessionHash: user._sessionHash || null } : null);
        if (!back.error) return { error: 502, message: 'فشل مزود الاستدلال أو عقده — استُرد الخصم كاملًا', refunded: true };
        await withCtx(this.app, this.tc(user, tenantId), (c) =>
          c.query('select suspend_operation($1,$2)', [tenantId, idempotencyKey]));
        return { error: 500, message: 'فشل المزود وفشل الاسترداد — الخصم معلق ويحتاج تدخلًا يدويًا', refunded: false, suspended: true };
      } catch (e2) {
        await withCtx(this.app, this.tc(user, tenantId), (c) =>
          c.query('select suspend_operation($1,$2)', [tenantId, idempotencyKey])).catch(() => {});
        return { error: 500, message: 'فشل المزود وفشل الاسترداد — الخصم معلق ويحتاج تدخلًا يدويًا', refunded: false, suspended: true };
      }
    }
  }

  async listInferenceRuns(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select id, provider, is_mock as "mock", action, reply_text as "replyText", action_payload as payload,
                guard_result as "guardResult", deliverable, trigger_message_id as "triggerMessageId", created_at as "createdAt"
         from inference_runs where conversation_id = $1 order by created_at desc limit 50`, [conversationId]);
      return { runs: r.rows };
    });
  }

  // --- مساعد البيع المحادثي (056): رسالة ← رد مقترح (mock موسوم) + مسودة عرض سعر حتمية ---
  // لا ينشئ أوردرًا ولا يخصم مخزونًا ولا يرسل شيئًا: يسجّل مسودة عرض يراجعها التاجر، والطلب
  // الفعلي يمر بمسارات القناة/التأكيد القائمة بكامل بواباتها. الحساب من صفوف القاعدة فقط.
  async merchantPaymentMethods(user,tenantId,input=null){
    const access=input?await this.access(user,tenantId,'settings'):await this.readAccess(user,tenantId,['orders','inbox','settings']);if(!access)return{error:404,message:'غير موجود'};if(access.error)return access;
    if(input&&(access.role!=='owner'))return{error:403,message:'تحديد طرق الدفع لمالك المتجر فقط'};
    if(input&&(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||!Array.isArray(input.methods)||input.methods.some(x=>!PAYMENT_METHODS.includes(x))||new Set(input.methods).size!==input.methods.length))return{error:400,message:'اختيارات طرق الدفع أو إصدارها غير صالح'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{const r=(await c.query(input?'select set_merchant_payment_methods($1,$2) r':'select get_merchant_payment_methods() r',input?[input.expectedRevision,input.methods]:[])).rows[0].r;return r.error?{error:409,message:'طرق الدفع تغيّرت. أعد تحميلها قبل الحفظ.'}:r;});
  }

  async salesAssist(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    const inner = await withCtx(this.app, {...this.tc(user, tenantId),readCommitted:true}, async (c) => {
      // آخر رسالة متسوق فعلية: رسائل النظام المولدة من أحداث القناة (ملخص «طلب
      // جديد:» و«تأكيد العميل للطلب») ليست كلام متسوق ولا تصلح زنادًا ولا تأكيدًا
      const last = await c.query(
        `select m.id, m.body, m.created_at, m.ingress_seq::text as "ingressSeq", cv.customer_name as "customerName" from inbox_messages m
         join conversations cv on cv.id = m.conversation_id
         where m.conversation_id = $1 and m.direction = 'inbound'
           and m.message_origin='shopper'
         order by m.ingress_seq desc limit 1`, [conversationId]);
      if (!last.rows[0]) return { error: 404, message: 'لا رسائل واردة في هذه المحادثة' };
      // Do not hold the ingress lock over provider work. After generation, pin
      // the source before any suggestion/quote write and reject a stale run.
      const pinSource=async()=>{
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['conversation:'+tenantId+':'+conversationId]);
        const current=(await c.query(`select id,ingress_seq::text as seq from inbox_messages where conversation_id=$1 and direction='inbound'
          and message_origin='shopper'
          order by ingress_seq desc limit 1`,[conversationId])).rows[0];
        return current?.id===last.rows[0].id&&current.seq===last.rows[0].ingressSeq;
      };
      const changed={error:409,code:'conversation_changed',message:'وصلت رسالة أحدث. شغّل المساعد على آخر رسالة قبل اعتماد المسودة.'};
      const paymentPolicy=(await c.query('select get_merchant_payment_methods() r')).rows[0].r;
      const shippingConfig=await this._shippingConfig(c),shippingTable=Object.fromEntries(shippingConfig.rates.map(r=>[r.governorate,r]));
      const prods = await c.query(
        `select id, title, price::float8 as price, stock, kind, count(*) over(partition by title)::int as "titleCount" from products where tenant_id = $1 and status = 'active' order by created_at desc limit 50`, [tenantId]);
      if (await this._ambiguousCatalogMessage(c, tenantId, last.rows[0].body)) {
        if(!await pinSource())return changed;
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['salesq:' + conversationId]);
        await c.query("update sales_quotes set status='superseded' where conversation_id=$1 and status='open'", [conversationId]);
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2', [CATALOG_CLARIFICATION,last.rows[0].id]);
        return {suggestion:{text:CATALOG_CLARIFICATION,mock:true,clarificationRequired:true},quote:null,closing:{stage:'catalog_ambiguous',mock:true}};
      }
      const promptRow = ({p:await this._merchantContextInstruction(c,tenantId,'inbox')});
      const plat = await this._platformSalesPrompt(c);
      const provider = getAiProvider();
      const systemPrompt = this._composeSalesPrompt(plat.prompt, promptRow ? promptRow.p : '');
      const history = (await c.query(
        `select direction, body from inbox_messages where conversation_id = $1
         and message_origin='shopper'
         order by ingress_seq desc limit 10`, [conversationId])).rows.reverse();
      const suggestion = await provider.generateReply({
        history, customerMessage: last.rows[0].body, products: prods.rows, customerName: last.rows[0].customerName, systemPrompt });
      const rejected = this._guardReplyDraft(provider, suggestion, prods.rows);
      if (rejected) return rejected;
      const extractedIntent=typeof provider.extractOrderIntent==='function' ? await provider.extractOrderIntent({customerMessage:last.rows[0].body,products:prods.rows}) : null;
      if(!await pinSource())return changed;
      await c.query('update inbox_messages set suggestion = $1, suggestion_mock = $2 where id = $3',
        [suggestion.text, provider.isMock === true, last.rows[0].id]);

      // The persisted quote is the identity-bearing snapshot, not a new calculation
      // under an old id. Adopt it even if catalog title/price/stock changed since.
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['salesq:' + conversationId]);
      const persisted = (await c.query(`select id, product_id as "productId", title_snapshot as title, qty,
        unit_price::float8 as "unitPrice", shipping::float8, total::float8, missing_fields as "missingFields",
        collected, source, status, created_at as "createdAt" from sales_quotes where conversation_id=$1 and message_id=$2`,
        [conversationId,last.rows[0].id])).rows[0];
      let quote = null;
      if (persisted) quote = { ...persisted, mock: persisted.source === 'sales-assist-mock',
        shippingStatus: persisted.shipping == null ? SHIPPING_DEFAULT.status : 'provisional', duplicate: true };

      // نية الطلب: تحليل موسوم؛ والمسودة تُحسب من صفوف القاعدة — سعر العميل في النص يُتجاهل
      if (!quote && typeof provider.extractOrderIntent === 'function') {
        const ex = extractedIntent;
        if (ex && ex.intent) {
          const p = prods.rows.find((x) => x.id === ex.intent.productId);
          if (p && p.stock > 0) {
            const body = last.rows[0].body;
            const missing = ['customer_name','payment_method'];
            const gov = Object.keys(shippingTable).find((g) => body.includes(g));
            if (!gov) missing.push('governorate');
            if (!/01[0-9]{9}/.test(body.replace(/\s/g, ''))) missing.push('phone');
            if (body.trim().length < 30) missing.push('address_details');
            const shipping = gov ? shippingTable[gov].price : null;
            const total = shipping == null ? null : p.price * ex.intent.qty + shipping;
            // 058: تسلسل المحادثة لمنع مسودتين مفتوحتين متزامنتين؛ التكرار على نفس
            // الرسالة يعيد القائم بلا صف جديد؛ رسالة أحدث تُخضع المفتوح السابق
            await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['salesq:' + conversationId]);
            const existing = (await c.query(
              `select id, product_id as "productId", title_snapshot as title, qty, unit_price::float8 as "unitPrice", shipping::float8, total::float8, missing_fields as "missingFields",source,status,created_at as "createdAt" from sales_quotes where conversation_id = $1 and message_id = $2`,
              [conversationId, last.rows[0].id])).rows[0];
            if (existing) {
              quote = { ...existing, mock: existing.source === 'sales-assist-mock',
                shippingStatus: existing.shipping == null ? SHIPPING_DEFAULT.status : 'provisional', duplicate: true };
            } else {
              await c.query(`update sales_quotes set status = 'superseded' where conversation_id = $1 and status = 'open'`, [conversationId]);
              const q = await c.query(
                `insert into sales_quotes (id, tenant_id, conversation_id, message_id, product_id, qty, unit_price, shipping, total, missing_fields, source, title_snapshot)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id, created_at as "createdAt"`,
                [id('sq'), tenantId, conversationId, last.rows[0].id, p.id, ex.intent.qty, p.price, shipping, total, missing,
                 provider.isMock ? 'sales-assist-mock' : 'sales-assist',p.title]);
              quote = {
                id: q.rows[0].id, productId: p.id, title: p.title, qty: ex.intent.qty,
                unitPrice: p.price, shipping, total, missingFields: missing,
                shippingStatus: gov ? shippingTable[gov].status : SHIPPING_DEFAULT.status, // مبدئي وليس تعريفًا مستقرًا
                mock: provider.isMock === true, createdAt: q.rows[0].createdAt,
              };
            }
          }
        }
      }
      // جولة 148: تجميع متعدد الأدوار — رسالة أخيرة بلا نية جديدة ومسودة مفتوحة:
      // التقط الحقول الناقصة من الرسائل اللاحقة للزناد (قارئ حتمي mock موسوم) وحدّث
      // المسودة القائمة بدل فتح مسودة جديدة. الشحن/الإجمالي من جدول الخادم دائمًا.
      if (!quote || !quote.status || quote.status === 'open') {
        const open = (await c.query(
          `select id, product_id as "productId", qty, unit_price::float8 as "unitPrice", missing_fields as "missingFields", collected
             from sales_quotes where conversation_id = $1 and status = 'open' order by created_at desc limit 1`, [conversationId])).rows[0];
        if (open) {
          const later = (await c.query(
            `select m.body from inbox_messages m join sales_quotes q on q.id = $2
             where m.conversation_id = $1 and m.direction = 'inbound' and m.ingress_seq >=
               (select ingress_seq from inbox_messages where id = q.message_id) order by m.ingress_seq`, [conversationId, open.id])).rows;
          // جولة 149: الأحدث يغلب (تصحيحات العميل تستبدل القيمة السابقة)، والمنفيّ
          // لا يُلتقط («مش فودافون» تمسح فودافون لا تثبّته)، وادعاء الدفع يُسجَّل
          // مقترحًا للتحقق اليدوي ولا يغيّر أي حالة مالية أبدًا.
          const col = { ...(open.collected || {}) };
          for (const m of later) {
            const body = m.body || '';
            const phoneM = normalizePhone(body).match(/01[0-9]{9}/g);
            if (phoneM) col.phone = phoneM[phoneM.length - 1];
            const govs = Object.keys(shippingTable).filter((g) => body.includes(g) && !new RegExp('(?:مش|غير|بدون|لا)\\s*' + g).test(body));
            if (govs.length) col.governorate = govs[govs.length - 1];
            if (body.length >= 10 && /شارع|عمارة|عنوان|دور|منطقة/.test(body)) {
              const start=body.search(/شارع|عمارة|عنوان|دور|منطقة/u);
              const address=body.slice(start).split(/(?:[،,;؛\n]|\s)+(?:و?الدفع|و?رقمي|و?تليفوني|و?موبايلي|و?اسمي|و?إسمي)(?=\s|[:：]|$)/u)[0].replace(/^(?:العنوان|عنواني|عنوان)\s*[:：]?\s*/u,'').trim().replace(/[،,;؛]+$/u,'').trim();
              if(address)col.addressDetails=address.slice(0,500);
            }
            const neg = (re) => new RegExp('(?:مش|غير|بدون|لا)\\s*(?:' + re.source + ')').test(body);
            if (neg(/فودافون/) && col.paymentMethod === 'vodafone_cash') delete col.paymentMethod;
            if (neg(/[إا]نستاباي/) && col.paymentMethod === 'instapay') delete col.paymentMethod;
            if (neg(/كاش|عند الاستلام/) && col.paymentMethod === 'cod') delete col.paymentMethod;
            if (!neg(/فودافون/) && /فودافون/.test(body)) col.paymentMethod = 'vodafone_cash';
            else if (!neg(/[إا]نستاباي/) && /[إا]نستاباي/.test(body)) col.paymentMethod = 'instapay';
            else if (!neg(/كاش|عند الاستلام/) && /كاش|عند الاستلام/.test(body)) col.paymentMethod = 'cod';
            const nm=customerNameCandidate(body);
            if(nm.status==='candidate'){col.customerName=nm.value;delete col.customerNameAmbiguous;}
            else if(nm.status==='ambiguous'){delete col.customerName;col.customerNameAmbiguous=true;}
            if (/حوّلت|حولت|دفعت|بعتلك|أرسلت الفلوس|ارسلت الفلوس|التحويل تم/.test(body)) {
              col.paymentClaim = true;
              col.paymentClaimNote = body.trim().slice(0, 160);
            }
          }
          const missing = [];
          if (!col.customerName) missing.push('customer_name');
          if (!PAYMENT_METHODS.includes(col.paymentMethod)||paymentPolicy.configured&&!paymentPolicy.methods.includes(col.paymentMethod)) missing.push('payment_method');
          if (!col.governorate) missing.push('governorate');
          if (!col.phone) missing.push('phone');
          if (!col.addressDetails) missing.push('address_details');
          const ship = col.governorate ? shippingTable[col.governorate] : null;
          const shipping = ship ? ship.price : null;
          const total = shipping == null ? null : open.unitPrice * open.qty + shipping;
          const upd = await c.query(
            `update sales_quotes set missing_fields = $3, collected = $4, shipping = $5, total = $6
             where id = $1 and tenant_id = $2 and status = 'open'
             returning id, product_id as "productId", title_snapshot as title, qty, unit_price::float8 as "unitPrice",
               shipping::float8, total::float8, missing_fields as "missingFields", collected, source, status, created_at as "createdAt"`,
            [open.id, tenantId, missing, JSON.stringify(col), shipping, total]);
          if (upd.rows[0]) {
            const q2 = upd.rows[0];
            quote = { ...q2, duplicate:quote?.duplicate, mock: q2.source === 'sales-assist-mock',
              shippingStatus: q2.shipping == null ? SHIPPING_DEFAULT.status : 'provisional', collected: true, collectedData: col };
          }
        }
      }
      if(quote?.collectedData?.customerNameAmbiguous){
        suggestion.text='ممكن تكتب اسم صاحب الطلب بعد كلمة "اسمي" لوحده، وباقي البيانات في سطر تاني؟';
        suggestion.mock=true;
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2',[suggestion.text,last.rows[0].id]);
      }
      const paymentStep=/دفع|تحويل|فودافون|[إا]نستاباي|كاش|عند الاستلام/.test(last.rows[0].body)||detectClosingVerdict(last.rows[0].body,quote?.title,prods.rows)==='confirm';
      if(paymentStep&&quote?.collectedData&&!quote.collectedData.customerNameAmbiguous&&paymentPolicy.configured&&(!paymentPolicy.methods.length||quote.collectedData.paymentMethod&&!paymentPolicy.methods.includes(quote.collectedData.paymentMethod))){
        const labels={cod:'كاش عند الاستلام',vodafone_cash:'فودافون كاش',instapay:'إنستاباي'};
        suggestion.text=paymentPolicy.methods.length
          ?'حسب اختيار صاحب المتجر، طريقة الدفع اللي اخترتها مش ضمن الطرق المتاحة دلوقتي. صاحب المتجر محدد: '+paymentPolicy.methods.map(m=>labels[m]).join('، ')+'. تفضّل أنهي طريقة؟ اختيار الطريقة مش تأكيد وصول أي مبلغ.'
          :'مفيش طريقة دفع متاحة مسجلة من صاحب المتجر حاليًا. هنحتاج مراجعته قبل ما نكمل الطلب، ومش مطلوب منك تحويل أي مبلغ دلوقتي.';
        suggestion.mock=true;
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2',[suggestion.text,last.rows[0].id]);
      }
      // جولة 149 (الساق الثالثة): توجيه تأكيد المتسوق الصريح إلى مسار الأوردر
      // القائم — محاكاة محوّل قناة موسومة. القيم المجمعة مقترحات لا وقائع حتى
      // تأكيد صريح بلا لبس؛ الإنشاء/التأكيد يمران بدوال القناة حرفيًا (تسعير
      // لحظي، مخزون، عنوان، بصمة شروط، ربط مُرسِل، سقوف) — لا لقطة المسودة ولا
      // مسار موازٍ. التخطيط هنا داخل المعاملة، والتوجيه الفعلي خارجها (سياق 104).
      let plan = null;
      let closing = null;
      if (quote && quote.status === 'open') {
        const convRow = (await c.query(
          `select cv.channel_id as "channelId", cv.external_participant as "externalParticipant", cv.customer_name as "customerName", tc.kind as "channelKind"
             from conversations cv left join tenant_channels tc on tc.id = cv.channel_id
            where cv.id = $1 and cv.tenant_id = $2`, [conversationId, tenantId])).rows[0];
        if (convRow && convRow.channelId) {
          const simChannel = convRow.channelKind === 'local-simulation';
          const ord = (await c.query(
            `select id, status, total::float8 as total, customer_name as "customerName",phone,governorate,address_details as "addressDetails",payment_method as "paymentMethod",terms_fingerprint as "termsFingerprint", created_at as "createdAt" from orders
             where tenant_id = $1 and source_quote_id = $2 order by created_at desc, id desc limit 1`, [tenantId, quote.id])).rows[0];
          const missingNow = [...(quote.missingFields || [])];
          const verdict = detectClosingVerdict(last.rows[0].body, quote.title, prods.rows);
          // رسالة تأكيد الشروط يجب أن تكون أحدث من إنشاء الأوردر — وإلا أعادت نفس
          // العبارة تأكيدين (إنشاء + شروط) من تأكيد واحد، وهو التفاف على الموافقة
          const freshConfirm = verdict === 'confirm' && (!ord || new Date(last.rows[0].created_at) > new Date(ord.createdAt));
          const colData = (quote.collectedData && typeof quote.collectedData === 'object') ? quote.collectedData
            : (quote.collected && typeof quote.collected === 'object' ? quote.collected : {});
          const messageReview=ord?(await c.query('select get_order_message_review($1) r',[ord.id])).rows[0].r:null;
          const changedDetail=messageReview?.pending===true;
          if (!colData.customerName && !missingNow.includes('customer_name')) missingNow.push('customer_name');
          if ((!PAYMENT_METHODS.includes(colData.paymentMethod)||paymentPolicy.configured&&!paymentPolicy.methods.includes(colData.paymentMethod)) && !missingNow.includes('payment_method')) missingNow.push('payment_method');
          if (verdict === 'payment_claim') {
            closing = { stage: 'blocked_payment_claim', orderId: ord ? ord.id : undefined, mock: true,
              summaryText: 'العميل يقول إنه دفع (ادعاء غير موثّق التقطه قارئ حتمي mock) — لا إنشاء ولا تأكيد طلب حتى يتحقق التاجر يدويًا.' };
          } else if (!ord && missingNow.length === 0 && verdict === 'confirm') {
            // 105: التوجيه على قنوات المحاكاة الموسومة فقط — قناة حقيقية تعرض
            // الملخص وتنتظر محوّل مزوّد معتمد (غير موجود — بوابة حية موقوفة)
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else plan = { kind: 'order', channelId: convRow.channelId, payload: {
              type: 'order', consentSource: { messageId: last.rows[0].id, ingressSeq: last.rows[0].ingressSeq }, productId: quote.productId, qty: quote.qty,
              customerName: colData.customerName,
              phone: colData.phone, governorate: colData.governorate, addressDetails: colData.addressDetails,
              paymentMethod: colData.paymentMethod || undefined,
              conversationId, sender: convRow.externalParticipant || undefined,
              quoteId: quote.id, eventId: 'mockclose:' + quote.id } };
          } else if(ord&&ord.status==='summary'&&changedDetail){
            closing={stage:'details_changed_review_required',orderId:ord.id,orderStatus:'summary',mock:true,
              summaryText:verdict==='confirm'?'فيه رسائل جديدة بعد إنشاء ملخص الطلب محتاجة مراجعة. الملخص القديم مش هيتأكد تلقائيًا. راجع الاسم والهاتف والعنوان وطريقة الدفع وحدّث ملخص الطلب من الأوردرات، وبعدها اعرض الشروط الجديدة واطلب موافقة جديدة.':undefined};
          } else if (ord && ord.status === 'summary') {
            // 105: الموافقة تُقاس على بصمة الشروط المعروضة فعلًا على المتسوق
            // (سجل channel_terms_presentations) لا على جلب حي لحظة التأكيد —
            // «نعم» عامة بعد إعادة تسعير غير مرئية ليست موافقة
            let pres = (await c.query(
              `select id, terms_fingerprint as "termsFingerprint",message_review_revision::text as "reviewRevision", created_at as "createdAt" from channel_terms_presentations
               where tenant_id = $1 and order_id = $2 order by created_at desc, id desc limit 1`, [tenantId, ord.id])).rows[0];
            if(pres&&messageReview&&pres.reviewRevision!==String(messageReview.revision))pres=null;
            if (!pres && simChannel) {
              pres = (await c.query(
                `insert into channel_terms_presentations (id, tenant_id, conversation_id, order_id, channel_id, shopper_handle, terms_fingerprint, total)
                 values ($1,$2,$3,$4,$5,$6,$7,$8) returning id, terms_fingerprint as "termsFingerprint", created_at as "createdAt"`,
                [id('ctp'), tenantId, conversationId, ord.id, convRow.channelId, convRow.externalParticipant || null, ord.termsFingerprint, ord.total])).rows[0];
            }
            if (pres && freshConfirm && new Date(last.rows[0].created_at) > new Date(pres.createdAt)) {
              if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
              else plan = { kind: 'confirm', channelId: convRow.channelId, orderId: ord.id, payload: {
                type: 'order_confirm', consentSource: { messageId: last.rows[0].id, ingressSeq: last.rows[0].ingressSeq }, orderId: ord.id, conversationId, customerName: convRow.customerName,
                termsFingerprint: pres.termsFingerprint, sender: convRow.externalParticipant || undefined,
                eventId: 'mockconfirm:' + ord.id + ':' + pres.termsFingerprint } };
            } else {
              closing = { stage: 'awaiting_terms_confirm', orderId: ord.id, orderStatus: 'summary', presented: !!pres, mock: true };
            }
          } else if (!ord && missingNow.length === 0) {
            closing = { stage: simChannel ? 'awaiting_shopper_confirm' : 'not_simulation_channel', mock: true,
              summaryText: simChannel ? `ملخص مقترح للعرض على العميل (حتمي mock — الأرقام من الخادم؛ السعر النهائي يُحسب لحظة إنشاء الطلب): ${quote.title} ×${quote.qty} — الوحدة ${quote.unitPrice} جنيه + شحن ${quote.shipping} = ${quote.total} جنيه. المحافظة: ${colData.governorate || '—'}، الهاتف: ${colData.phone || '—'}، العنوان: ${colData.addressDetails || '—'}، الدفع: ${colData.paymentMethod || '—'}. بانتظار تأكيد العميل الصريح.` : undefined };
          } else if (ord) {
            closing = { stage: 'closed', orderId: ord.id, orderStatus: ord.status, mock: true };
          }
        }
      }
      return { suggestion, quote, plan, closing, paymentPolicy, lastMessageId: last.rows[0].id };
    });
    if (inner.error || (!inner.plan && !inner.closing)) return inner;
    const { suggestion, quote, plan, closing, lastMessageId } = inner;
    let text = closing && closing.summaryText ? closing.summaryText : (suggestion && suggestion.text);
    if (!plan) {
      if (closing && closing.summaryText && text !== suggestion.text)
        await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
          'update inbox_messages set suggestion = $1, suggestion_mock = true where id = $2', [text, lastMessageId]));
      return { suggestion: { ...(suggestion || {}), text, mock: true }, quote, closing, paymentPolicy:inner.paymentPolicy };
    }
    // التوجيه الفعلي خارج معاملة التاجر: المحوّل المحاكى يسكّ سياق القناة (104)
    // ويمر بمسار الوبهوك الحقيقي حرفيًا. معرّف الحدث حتمي — الإعادة duplicate بلا أثر.
    const routed = await this.channelInboundInternal(tenantId, plan.channelId, plan.payload);
    let outClosing;
    if (routed.error) {
      outClosing = { stage: plan.kind === 'order' ? 'create_failed' : 'confirm_failed', code: routed.error,
        message: routed.message, staleTerms: routed.staleTerms === true, mock: true };
      // 105: شروط تقادمت بعد عرضها (تعديل/إعادة تسعير بين العرض والموافقة) —
      // أعد عرض الشروط الحالية فورًا؛ الموافقة التالية تُقاس على العرض الجديد
      if (plan.kind === 'confirm' && routed.staleTerms === true) {
        const fresh = await withCtx(this.app, this.tc(user, tenantId), async (c2) => (await c2.query(
          `select id, status, total::float8 as total, terms_fingerprint as "termsFingerprint" from orders where tenant_id = $1 and id = $2`, [tenantId, plan.orderId])).rows[0]);
        if (fresh) {
          await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
            `insert into channel_terms_presentations (id, tenant_id, conversation_id, order_id, channel_id, shopper_handle, terms_fingerprint, total)
             values ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id('ctp'), tenantId, plan.payload.conversationId, fresh.id, plan.channelId, plan.payload.sender || null, fresh.termsFingerprint, fresh.total]));
          outClosing.stage = 'terms_changed_represented';
        }
      }
    } else {
      // صف الأوردر بعد المسار: الحالة والإجمالي والبصمة من القاعدة لا من الطلب
      const o = await withCtx(this.app, this.tc(user, tenantId), async (c2) => (await c2.query(
        `select id, status, qty, unit_price::float8 as "unitPrice", shipping::float8, total::float8 as total,
                terms_fingerprint as "termsFingerprint" from orders
         where tenant_id = $1 and source_quote_id = $2 order by created_at desc, id desc limit 1`, [tenantId, quote.id])).rows[0]);
      if (plan.kind === 'order') {
        // 105: سجل عرض الشروط على المتسوق فور إنشاء الملخص — الموافقة اللاحقة
        // تُقاس على هذه البصمة المعروضة، وتغيّر الشروط لاحقًا يُتقادمها
        if (o && !routed.duplicate)
          await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
            `insert into channel_terms_presentations (id, tenant_id, conversation_id, order_id, channel_id, shopper_handle, terms_fingerprint, total)
             values ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id('ctp'), tenantId, plan.payload.conversationId, o.id, plan.channelId, plan.payload.sender || null, o.termsFingerprint, o.total]));
        outClosing = { stage: routed.duplicate ? (o && o.status === 'summary' ? 'awaiting_terms_confirm' : 'closed') : 'order_created',
          orderId: o && o.id, orderStatus: o && o.status, total: o && o.total, termsFingerprint: o && o.termsFingerprint,
          duplicate: routed.duplicate === true, mock: true };
        if (o) text = `ملخص الطلب للعميل (محوّل محاكى mock — من القاعدة): ${quote.title} ×${o.qty} — الوحدة ${o.unitPrice} جنيه + شحن ${o.shipping} = الإجمالي ${o.total} جنيه. الحالة: ملخص بانتظار تأكيد العميل على الشروط المعروضة.`;
      } else {
        outClosing = { stage: routed.duplicate ? 'closed' : 'confirmed', orderId: plan.orderId,
          orderStatus: o && o.status, duplicate: routed.duplicate === true, mock: true };
        if (o) text = `محوّل القناة المحاكى (mock) وجّه تأكيد العميل على الشروط المعروضة — حالة الطلب الآن: ${o.status}.`;
      }
      if (text && text !== suggestion.text)
        await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
          'update inbox_messages set suggestion = $1, suggestion_mock = true where id = $2', [text, lastMessageId]));
    }
    return { suggestion: { ...(suggestion || {}), text, mock: true }, quote, closing: outClosing };
  }

  // --- مساعد الحجز المحادثي (084): يوازي مساعد البيع للخدمات — رد مقترح mock موسوم +
  // عرض خانات حتمي من محرك الخانات (لقطة بلا التزام). الحجز الفعلي عبر مسار القناة فقط.
  async bookingAssist(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    const inner = await withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // آخر رسالة متسوق فعلية — الأسطر النظامية المولدة من أحداث القناة («حجز
      // جديد:» و«طلب جديد:» و«تأكيد العميل للطلب») ليست كلام متسوق ولا تصلح
      // زنادًا ولا اختيار خانة ولا تأكيدًا (جولة 152)
      const last = await c.query(
        `select m.id, m.body, m.created_at, m.ingress_seq::text as "ingressSeq", cv.customer_name as "customerName" from inbox_messages m
         join conversations cv on cv.id = m.conversation_id
         where m.conversation_id = $1 and m.direction = 'inbound'
           and m.message_origin='shopper'
         order by m.ingress_seq desc limit 1`, [conversationId]);
      if (!last.rows[0]) return { error: 404, message: 'لا رسائل واردة في هذه المحادثة' };
      const services = await c.query(
        `select id, title, price::float8 as price, duration_minutes as "durationMinutes",
           (select count(*)::int from products allp where allp.tenant_id=products.tenant_id and allp.status='active' and allp.title=products.title) as "titleCount"
         from products where tenant_id = $1 and status = 'active' and kind = 'service' order by created_at desc limit 50`, [tenantId]);
      if (await this._ambiguousCatalogMessage(c, tenantId, last.rows[0].body)) {
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['bookq:' + conversationId]);
        await c.query("update booking_offers set status='superseded' where conversation_id=$1 and status='open'", [conversationId]);
        await c.query('update inbox_messages set suggestion=$1,suggestion_mock=true where id=$2', [CATALOG_CLARIFICATION,last.rows[0].id]);
        return {suggestion:{text:CATALOG_CLARIFICATION,mock:true,clarificationRequired:true},offer:null,closing:{stage:'catalog_ambiguous',mock:true}};
      }
      const provider = getAiProvider();
      // اقتراح الحجز قالب محلي حتمي مبني على محرك الخانات نفسه — مراجعة 116: قالب
      // البضائع العام لا يفهم الخدمات (ادعى «غير متوفر» لأن المخزون صفر) فناقض العرض.
      // لا مزود هنا أصلًا: النص يُشتق من الخانات المحسوبة ويُوسم mock دائمًا.
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['bookq:' + conversationId]);
      const persisted = (await c.query(
        `select id, product_id as "productId", title_snapshot as title, slots, missing_fields as "missingFields",
                source, status, created_at as "createdAt" from booking_offers where conversation_id = $1 and message_id = $2`,
        [conversationId, last.rows[0].id])).rows[0];
      const custName = last.rows[0].customerName || 'بيك';
      // مراجعة 117: النص كالشرائح — لحظات فريدة فقط؛ اللقطات المخزنة تبقى لكل مسرب
      // والتحويل بمورد صريح محفوظ. تكرار اللحظة نفسها لمسربين في النص يضلل التاجر
      const uniqueInstants = (slots) => {
        const seen = new Set(); const out = [];
        for (const sl of slots || []) { if (!seen.has(sl.startsAt)) { seen.add(sl.startsAt); out.push(sl); } }
        return out;
      };
      let offer = null;
      let text;
      if (persisted) {
        const tzP = (await this._tenantTz(c, tenantId)).timezone;
        const fmtP = (iso) => new Intl.DateTimeFormat('ar-EG', { timeZone: tzP, weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
        const textP = persisted.slots.length
          ? `أهلًا ${custName}! ${persisted.title} متاح — أقرب خانات: ${uniqueInstants(persisted.slots).slice(0, 3).map((sl) => fmtP(sl.startsAt)).join('، ')}. اختر خانة وابعت رقم تليفونك.`
          : `أهلًا ${custName}! استلمنا طلب الحجز — هنأكد المواعيد المتاحة ونرد عليك.`;
        text = textP;
        offer = { ...persisted, mock: persisted.source === 'booking-assist-mock', duplicate: true };
      }

      const body = last.rows[0].body;
      // العرض المفتوح الحالي يُحسب قبل التوليد (جولة 152): رسالة جديدة بلا ذكر
      // صريح لعنوان خدمة لا تُنتج عرضًا جديدًا يُتقادم عرضًا قيد الإغلاق — تسمية
      // الخدمة صراحة = طلب جديد يُخضع المفتوح (سلوك 115 محفوظ للرسالة الأولى)
      const openOffer = (await c.query(
        `select bo.id, bo.product_id as "productId", bo.title_snapshot as title, bo.slots,
                p.price::float8 as price, p.duration_minutes as "durationMinutes"
           from booking_offers bo join products p on p.id = bo.product_id and p.tenant_id = bo.tenant_id
          where bo.conversation_id = $1 and bo.tenant_id = $2 and bo.status = 'open'
          order by bo.created_at desc, bo.id desc limit 1`, [conversationId, tenantId])).rows[0];
      const namesService = services.rows.some((x) => x.title && body.includes(x.title));
      if (!persisted && (!openOffer || namesService)) {
      // مطابقة حتمية بعنوان الخدمة؛ خدمة نشطة وحيدة تُختار ضمنًا — لا استدلال AI هنا
      const svc = services.rows.find((x) => body.includes(x.title)) || (services.rows.length === 1 ? services.rows[0] : null);
      if (svc) {
        const p = await this._serviceProduct(c, tenantId, svc.id);
        const tz = await this._tenantTz(c, tenantId);
        if (p && tz.timezone_confirmed_at) {
          const resources = await this._activeResources(c, tenantId, svc.id);
          const rows = await this._scheduleRows(c, tenantId, svc.id);
          const laneIds = resources.length ? resources.map((r) => r.id) : [null];
          const laneBusy = this._laneBusyAllocation(rows.busy, laneIds, p.capacityPerSlot);
          const all = [];
          for (const laneId of laneIds)
            for (const sl of this._laneSlots({ p, timezone: tz.timezone, rows, laneId, laneBusy }))
              all.push({ startsAt: sl.startsAt, endsAt: sl.endsAt, resourceId: laneId, remaining: sl.remaining });
          all.sort((x, y) => (+new Date(x.startsAt)) - (+new Date(y.startsAt)));
          const slots = all.slice(0, 5);
          const fmt = (iso) => new Intl.DateTimeFormat('ar-EG', { timeZone: tz.timezone, weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
          if (slots.length) {
            const missing = [];
            if (!/01[0-9]{9}/.test(body.replace(/\s/g, ''))) missing.push('phone');
            await c.query(`update booking_offers set status = 'superseded' where conversation_id = $1 and status = 'open'`, [conversationId]);
            const q = await c.query(
              `insert into booking_offers (id, tenant_id, conversation_id, message_id, product_id, title_snapshot, slots, missing_fields, source)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, created_at as "createdAt"`,
              [id('bo'), tenantId, conversationId, last.rows[0].id, svc.id, svc.title, JSON.stringify(slots), missing,
               provider.isMock ? 'booking-assist-mock' : 'booking-assist']);
            offer = { id: q.rows[0].id, productId: svc.id, title: svc.title, slots, missingFields: missing,
                      mock: provider.isMock === true, status: 'open', createdAt: q.rows[0].createdAt };
            text = `أهلًا ${custName}! ${svc.title} متاح — أقرب خانات: ${uniqueInstants(slots).slice(0, 3).map((sl) => fmt(sl.startsAt)).join('، ')}. اختر خانة وابعت رقم تليفونك.`;
          } else {
            text = `أهلًا ${custName}! ${svc.title} مكتمل الحجوزات في النافذة الحالية — تحب أقولك أول ما تفتح خانات؟`;
          }
        } else {
          text = `أهلًا ${custName}! استلمنا طلب حجز ${svc.title} — هنأكد المواعيد المتاحة ونرد عليك.`;
        }
      } else {
        const names = services.rows.slice(0, 3).map((x) => x.title).join('، ');
        text = names
          ? `أهلًا ${custName}! أقدر أساعدك في حجز: ${names} — قولّي الخدمة والوقت المناسب ليك.`
          : `أهلًا ${custName}! أقدر أساعدك في الحجوزات — قولّي الخدمة المناسبة ليك.`;
      }
      }
      const suggestion = { text, mock: true, provider: provider.name };
      await c.query('update inbox_messages set suggestion = $1, suggestion_mock = $2 where id = $3', [suggestion.text, true, last.rows[0].id]);

      // جولة 152 (إغلاق الخدمة): موازاة إغلاق البيع (149-151) — اختيار المتسوق
      // خانةً معروضة بعينها يُسجَّل عرضًا إلحاقيًا (107)، وموافقته الصريحة
      // اللاحقة على العرض المعروض تُوجَّه لمسار حجز القناة حرفيًا (إتاحة
      // متسلسلة، نسب عرض، ربط مُرسِل). التخطيط داخل المعاملة والتوجيه خارجها.
      let plan = null;
      let closing = null;
      {
        const convRow = (await c.query(
          `select cv.channel_id as "channelId", cv.external_participant as "externalParticipant", cv.customer_name as "customerName", tc.kind as "channelKind"
             from conversations cv left join tenant_channels tc on tc.id = cv.channel_id
            where cv.id = $1 and cv.tenant_id = $2`, [conversationId, tenantId])).rows[0];
        if (openOffer && convRow && convRow.channelId) {
          const simChannel = convRow.channelKind === 'local-simulation';
          const tzB = (await this._tenantTz(c, tenantId)).timezone;
          const fmtS = (iso) => new Intl.DateTimeFormat('ar-EG', { timeZone: tzB, weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
          const bk = (await c.query(
            `select id, status from bookings where tenant_id = $1 and source_offer_id = $2 order by created_at desc, id desc limit 1`, [tenantId, openOffer.id])).rows[0];
          // تجميع الهاتف من سجل المحادثة (الأسطر النظامية مستبعدة) — الأحدث
          // يغلب: أول تطابق من الأحدث للأقدم هو الرقم الحالي (مراجعة 152ج)
          const hist = await c.query(
            `select body from inbox_messages where conversation_id = $1 and direction = 'inbound'
               and message_origin='shopper'
             order by ingress_seq desc limit 30`, [conversationId]);
          let phone = null;
          for (const m of hist.rows) { const pm = normalizePhone(m.body || '').match(/01[0-9]{9}/g); if (pm) { phone = pm[pm.length - 1]; break; } }
          // آخر قرار على العروض (108): عرض معلق أو رفض مسجل — الرفض يسقط ما قبله
          const lastDec = (await c.query(
            `select id, offer_id as "offerId", starts_at as "startsAt", resource_id as "resourceId",
                    price::float8 as price, duration_minutes as "durationMinutes", kind, phone, created_at as "createdAt"
               from booking_presentations where tenant_id = $1 and conversation_id = $2 order by created_at desc, id desc limit 1`, [tenantId, conversationId])).rows[0];
          const pres = lastDec && lastDec.kind === 'presentation' ? lastDec : null;
          const verdict = detectClosingVerdict(body, openOffer.title, []);
          // نفس مجموعة الخانات الظاهرة في نص العرض (ثلاث لحظات فريدة) تحكم
          // الاختيار — «الرابعة» لا تختار خانة لم تُعرض (مراجعة 152د)
          const displayed = uniqueInstants(openOffer.slots).slice(0, 3);
          const choice = detectBookingSlotChoice(body, displayed, tzB);
          const refusal = /(?:^|\s)(لا|لأ|بلاش|الغي|ألغي|كنسل|مش عايز|مش عاوز)(?:\s|$|[.!،؟])/.test(body);
          // لا قيد تركيبي إطلاقًا قبل بوابة المحاكاة (مراجعة 152هـ): أي سجل
          // (عرض أو رفض) يُكتب لقناة محاكاة موسومة فقط
          const recordPresentation = async (sl) => {
            const fp = (await c.query('select booking_presentation_fingerprint($1,$2,$3,$4,$5,$6) as f',
              [openOffer.id, sl.startsAt, sl.resourceId || null, openOffer.productId, openOffer.price, openOffer.durationMinutes])).rows[0].f;
            await c.query(
              `insert into booking_presentations (id, tenant_id, conversation_id, offer_id, channel_id, shopper_handle, starts_at, resource_id, fingerprint, price, duration_minutes, kind, phone)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'presentation',$12)`,
              [id('bp'), tenantId, conversationId, openOffer.id, convRow.channelId, convRow.externalParticipant || null,
               sl.startsAt, sl.resourceId || null, fp, openOffer.price, openOffer.durationMinutes, phone]);
          };
          const presentText = (sl) => `ملخص حجز مقترح للعرض على العميل (حتمي mock — الخانة تُطابَق مع الإتاحة الحية لحظة الإنشاء): ${openOffer.title} — ${fmtS(sl.startsAt)} — المدة ${openOffer.durationMinutes} دقيقة — السعر ${openOffer.price} جنيه — الهاتف ${phone}. بانتظار تأكيد العميل الصريح على هذه الخانة.`;
          if (verdict === 'payment_claim') {
            closing = { stage: 'blocked_payment_claim', mock: true,
              summaryText: 'العميل يقول إنه دفع (ادعاء غير موثّق التقطه قارئ حتمي mock) — لا إنشاء حجز حتى يتحقق التاجر يدويًا.' };
          } else if (bk) {
            closing = { stage: 'booked', bookingId: bk.id, bookingStatus: bk.status, mock: true };
          } else if (refusal && pres) {
            // رفض/إلغاء صريح لعرض معلق: قرار مسجل يسقطه — لا موافقة معلقة تبقى
            // صالحة بعده؛ حجز لاحق يتطلب اختيارًا وموافقة جديدتين (مراجعة 152و)
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else {
              await c.query(
                `insert into booking_presentations (id, tenant_id, conversation_id, offer_id, channel_id, shopper_handle, starts_at, resource_id, fingerprint, price, duration_minutes, kind, phone)
                 select $1, tenant_id, conversation_id, offer_id, channel_id, shopper_handle, starts_at, resource_id, fingerprint, price, duration_minutes, 'declined', phone
                   from booking_presentations where id = $2`, [id('bpd'), pres.id]);
              closing = { stage: 'presentation_declined', mock: true,
                summaryText: 'العميل رفض/ألغى العرض المعلق (قارئ حتمي mock) — سُجّل القرار وأُسقط العرض؛ أي حجز لاحق يتطلب اختيار خانة وموافقة جديدتين.' };
            }
          } else if (choice && (!pres || pres.offerId !== openOffer.id || +new Date(choice.startsAt) !== +new Date(pres.startsAt) || (choice.resourceId || null) !== (pres.resourceId || null))) {
            // اختيار خانة من المجموعة المعروضة: أول مرة، أو بديل لعرض معلق
            // (إعادة اختيار تحل محله بعرض أحدث — مراجعة 152ز)، أو من عرض مُجدد
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else if (!phone) closing = { stage: 'awaiting_phone', mock: true,
              summaryText: 'العميل اختار خانة — محتاجين رقم تليفونه قبل عرض ملخص التأكيد (حتمي mock).' };
            else {
              await recordPresentation(choice);
              closing = { stage: 'awaiting_booking_confirm', mock: true, summaryText: presentText(choice) };
            }
          } else if (pres && pres.offerId !== openOffer.id) {
            // العرض اتجدد بعد العرض المسجل — الموافقة على العرض القديم متقادمة؛
            // تُعرض الخانات الحالية ويُنتظر اختيار جديد (لا توجيه على المتقادم)
            closing = { stage: 'offer_changed_represented', mock: true,
              summaryText: `اتجدد عرض الخانات بعد آخر عرض مسجل (حتمي mock) — الخانات الحالية: ${displayed.map((sl) => fmtS(sl.startsAt)).join('، ')}. بانتظار اختيار العميل خانة من العرض الحالي ثم تأكيده.` };
          } else if (pres && phone && pres.phone !== phone) {
            // مراجعة 153: الهاتف من تفاصيل الملخص المعروض — رقم أحدث في السجل
            // يخالف العرض المعلق (تصحيح أو تأكيد يحمل رقمًا مغايرًا) = تفاصيل
            // متغيرة: يُسجَّل عرض متجدد بالرقم الحالي ويُنتظر موافقة جديدة
            // عليه، بدل توجيه صامت على تفاصيل لم تُعرض على العميل.
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else {
              await recordPresentation({ startsAt: pres.startsAt, resourceId: pres.resourceId });
              closing = { stage: 'details_changed_represented', mock: true,
                summaryText: `اتغيرت تفاصيل العرض بعد العرض السابق — أعاد محوّل المحاكاة عرض الملخص بالرقم الأحدث (حتمي mock): ${openOffer.title} — ${fmtS(pres.startsAt)} — المدة ${openOffer.durationMinutes} دقيقة — السعر ${openOffer.price} جنيه — الهاتف ${phone}. بانتظار موافقة جديدة على هذا الملخص.` };
            }
          } else if (pres && verdict === 'confirm' && new Date(last.rows[0].created_at) > new Date(pres.createdAt)) {
            // حارس الحداثة: الموافقة رسالة أحدث من تسجيل العرض — نفس الرسالة لا
            // تختار وتؤكد، وتشغيل المساعد من جهة التاجر لا يحسب موافقة أبدًا
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else if (!phone) closing = { stage: 'awaiting_phone', mock: true,
              summaryText: 'محتاجين رقم تليفون العميل قبل توجيه تأكيد الحجز (حتمي mock).' };
            else if (Number(pres.price) !== Number(openOffer.price) || pres.durationMinutes !== openOffer.durationMinutes) {
              // 108: الشروط (سعر/مدة) تغيّرت بين العرض والموافقة — لا حجز على
              // الشروط القديمة: أعد العرض بالشروط الحالية على نفس الخانة إن
              // بقيت معروضة وانتظر موافقة جديدة؛ وإلا اطلب اختيارًا جديدًا
              const stillOffered = (openOffer.slots || []).some((sl) =>
                +new Date(sl.startsAt) === +new Date(pres.startsAt) && (sl.resourceId || null) === (pres.resourceId || null));
              if (stillOffered) {
                await recordPresentation({ startsAt: pres.startsAt, resourceId: pres.resourceId });
                closing = { stage: 'terms_changed_represented', mock: true,
                  summaryText: `تغيّرت شروط الخدمة بعد العرض السابق — أعاد محوّل المحاكاة عرضها بالشروط الحالية (حتمي mock): ${openOffer.title} — ${fmtS(pres.startsAt)} — المدة ${openOffer.durationMinutes} دقيقة — السعر ${openOffer.price} جنيه. بانتظار موافقة جديدة.` };
              } else {
                closing = { stage: 'offer_changed_represented', mock: true,
                  summaryText: `الخانة المعروضة سابقًا لم تعد ضمن العرض الحالي (حتمي mock) — الخانات الحالية: ${displayed.map((sl) => fmtS(sl.startsAt)).join('، ')}. بانتظار اختيار جديد.` };
              }
            }
            else plan = { kind: 'booking', channelId: convRow.channelId, title: openOffer.title, whenText: fmtS(pres.startsAt), productId: openOffer.productId, payload: {
              type: 'booking', consentSource: { messageId: last.rows[0].id, ingressSeq: last.rows[0].ingressSeq }, offerId: pres.offerId, startsAt: pres.startsAt, resourceId: pres.resourceId,
              customerName: convRow.customerName || 'عميل', phone, conversationId,
              sender: convRow.externalParticipant || undefined, eventId: 'mockbook:' + pres.id,
              expect: { price: Number(pres.price), durationMinutes: pres.durationMinutes } } };
          } else if (pres) {
            // عرض مسجل بانتظار موافقة لم ترد بعد — إعادة عرض الحالة بلا توجيه
            closing = { stage: 'awaiting_booking_confirm', mock: true };
          } else if (lastDec && lastDec.kind === 'declined' && !choice && verdict !== 'confirm') {
            // رفض مسجل هو آخر قرار — إعادة عرض الحالة بلا قيد جديد
            closing = { stage: 'presentation_declined', mock: true };
          } else if (verdict === 'confirm') {
            // قناة حقيقية: الإغلاق المحاكى كله غير متاح عليها — الرفض أولًا
            if (!simChannel) closing = { stage: 'not_simulation_channel', mock: true };
            else closing = { stage: 'awaiting_slot_choice', mock: true,
              summaryText: 'تأكيد عام بلا خانة بعينها معروضة ومسجلة — العميل يختار خانة من المعروض أولًا ثم يؤكد عليها (حتمي mock).' };
          }
        }
      }
      return { suggestion, offer, plan, closing, lastMessageId: last.rows[0].id };
    });
    if (inner.error || (!inner.plan && !inner.closing)) return inner;
    const { suggestion, offer, plan, closing, lastMessageId } = inner;
    let text = closing && closing.summaryText ? closing.summaryText : (suggestion && suggestion.text);
    if (!plan) {
      if (closing && closing.summaryText && suggestion && text !== suggestion.text)
        await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
          'update inbox_messages set suggestion = $1, suggestion_mock = true where id = $2', [text, lastMessageId]));
      return { suggestion: { ...(suggestion || {}), text, mock: true }, offer, closing };
    }
    // التوجيه الفعلي خارج معاملة التاجر: المحوّل المحاكى يمر بمسار ويبهوك الحجز
    // حرفيًا (_channelBookingInbound: نسب العرض، الخانة من المعروض، الإتاحة
    // المتسلسلة). معرّف الحدث حتمي — الإعادة duplicate بلا أثر.
    const routed = await this.channelInboundInternal(tenantId, plan.channelId, plan.payload);
    let outClosing;
    if (routed.error) {
      outClosing = { stage: 'create_failed', code: routed.error, message: routed.message, mock: true };
      // 108: سباق التزام — الشروط تغيّرت بين التخطيط والفحص الذري: أعد عرضها
      // بالشروط الحالية على نفس الخانة (إن بقيت معروضة) وانتظر موافقة جديدة
      if (routed.code === 'terms_changed') {
        const re = await withCtx(this.app, this.tc(user, tenantId), async (c2) => {
          const o = (await c2.query(
            `select bo.id, bo.slots, p.price::float8 as price, p.duration_minutes as "durationMinutes"
               from booking_offers bo join products p on p.id = bo.product_id and p.tenant_id = bo.tenant_id
              where bo.id = $1 and bo.tenant_id = $2 and bo.status = 'open'`, [plan.payload.offerId, tenantId])).rows[0];
          if (!o) return false;
          const still = (o.slots || []).some((sl) =>
            +new Date(sl.startsAt) === +new Date(plan.payload.startsAt) && (sl.resourceId || null) === (plan.payload.resourceId || null));
          if (!still) return false;
          const fp = (await c2.query('select booking_presentation_fingerprint($1,$2,$3,$4,$5,$6) as f',
            [plan.payload.offerId, plan.payload.startsAt, plan.payload.resourceId || null, plan.productId, o.price, o.durationMinutes])).rows[0].f;
          await c2.query(
            `insert into booking_presentations (id, tenant_id, conversation_id, offer_id, channel_id, shopper_handle, starts_at, resource_id, fingerprint, price, duration_minutes, kind, phone)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'presentation',$12)`,
            [id('bp'), tenantId, plan.payload.conversationId, plan.payload.offerId, plan.channelId, plan.payload.sender || null,
             plan.payload.startsAt, plan.payload.resourceId || null, fp, o.price, o.durationMinutes, plan.payload.phone || null]);
          return { price: o.price, durationMinutes: o.durationMinutes };
        });
        if (re) outClosing = { stage: 'terms_changed_represented', mock: true,
          summaryText: `تغيّرت شروط الخدمة لحظة التنفيذ — أعاد محوّل المحاكاة عرضها بالشروط الحالية (حتمي mock): المدة ${re.durationMinutes} دقيقة — السعر ${re.price} جنيه. بانتظار موافقة جديدة.` };
      }
    } else {
      const bkg = routed.booking || null;
      outClosing = { stage: routed.duplicate ? 'booked' : 'booking_created', bookingId: bkg && bkg.id,
        bookingStatus: bkg && bkg.status, duplicate: routed.duplicate === true, mock: true };
      if (bkg) text = `محوّل القناة المحاكى (mock) وجّه موافقة العميل على الخانة المعروضة — أُنشئ حجز: ${plan.title} — ${plan.whenText}. الحالة: ${bkg.status} (بانتظار تأكيد التاجر).`;
      if (text && suggestion && text !== suggestion.text)
        await withCtx(this.app, this.tc(user, tenantId), (c2) => c2.query(
          'update inbox_messages set suggestion = $1, suggestion_mock = true where id = $2', [text, lastMessageId]));
    }
    return { suggestion: { ...(suggestion || {}), text, mock: true }, offer, closing: outClosing };
  }

  async listBookingOffers(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => ({
      timezone: (await this._tenantTz(c, tenantId)).timezone,
      offers: (await c.query(
        `select bo.id, bo.product_id as "productId", bo.title_snapshot as title, bo.slots,
                bo.missing_fields as "missingFields", bo.source, bo.status, bo.created_at as "createdAt",
                (select json_build_object('id', b.id, 'status', b.status, 'startsAt', b.starts_at)
                 from bookings b where b.tenant_id = bo.tenant_id and b.source_offer_id = bo.id
                 order by b.created_at desc, b.id desc limit 1) as "booking"
         from booking_offers bo where bo.conversation_id = $1 order by bo.created_at desc limit 50`, [conversationId])).rows,
    }));
  }

  async localSalesStatus(user, tenantId, conversationId) {
    const m = await this.membership(user, tenantId);
    if (!m) return {error:404,message:'غير موجود'};
    if (m.role !== 'owner') return {error:403,message:'حالة التحضير المحلي لمالك المتجر فقط'};
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      const out=(await c.query('select get_local_sales_status($1) as r',[conversationId])).rows[0].r;
      return out.error ? {error:404,message:'المحادثة غير موجودة'} : out;
    });
  }

  // --- تجهيز عملية بيع محلية (068 عبر التطبيق): منحة كلفة قصيرة + ظرف محاكاة + حجز، للمالك فقط.
  // لا يرسل شيئًا أبدًا: sendAuthorized يبقى false، والإرسال فعل بشري صريح خارج هذا المسار.
  // الخطوة الواحدة = منحة (sales-reply، نطاقها مشتري المحادثة بالضبط) ثم prepare الذرية.
  async prepareLocalSales(user, tenantId, conversationId, quoteId, { cap = 30, windowMinutes = 1440 } = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'تجهيز رد البيع المحلي للمالك فقط' };
    if (typeof quoteId !== 'string' || !quoteId || hasNul(quoteId) || quoteId.length > 40)
      return { error: 400, message: 'quoteId مطلوب' };
    if (!Number.isInteger(cap) || cap < 1 || cap > 1000 ||
        !Number.isInteger(windowMinutes) || windowMinutes < 5 || windowMinutes > 43200)
      return { error: 400, message: 'سقف الكلفة (1-1000) ونافذة المنحة بالدقائق (5-43200) مطلوبان' };
    // فشل التجهيز بعد إنشاء المنحة يعيد المعاملة كاملة: لا منحة يتيمة بلا عملية أبدًا
    try {
      return await withCtx(this.app, this.tc(user, tenantId), async (c) => {
        const q = await c.query(
          `select sq.id, cv.channel_id, cv.external_participant from sales_quotes sq
           join conversations cv on cv.id = sq.conversation_id and cv.tenant_id = sq.tenant_id
           where sq.id = $1 and sq.tenant_id = $2 and sq.conversation_id = $3`, [quoteId, tenantId, conversationId]);
        const row = q.rows[0];
        if (!row) return { error: 404, message: 'المسودة غير موجودة' };
        if (!row.channel_id || !row.external_participant)
          return { error: 409, message: 'المحادثة غير مربوطة بقناة ومشترٍ — التجهيز المحلي يتطلب قناة بمشارك خارجي' };
        // تكرار الاستدعاء لا يكدّس منحًا: عملية قائمة لنفس رسالة المسودة تُعاد كما هي
        const st = await c.query('select get_local_sales_status($1) as r', [conversationId]);
        const existing = ((st.rows[0].r && st.rows[0].r.operations) || []).find((op) => op.quoteId === quoteId);
        if (existing) return { operation: { id: existing.id, quoteId, duplicate: true, localFixture: true, sendAuthorized: false } };
        const g = await c.query(
          `select create_local_cost_grant($1,'sales-reply',$2,'USD',6,$3,clock_timestamp(),clock_timestamp() + make_interval(mins => $4)) as r`,
          [row.channel_id, '+' + row.external_participant, cap, windowMinutes]);
        const grant = g.rows[0].r;
        if (grant.error) return { error: 409, message: 'تعذر إنشاء منحة الكلفة المحلية', detail: String(grant.error) };
        const prep = await c.query('select prepare_local_sales_operation($1,$2,$3,$4,$5,$6) as r',
          [quoteId, grant.id, grant.revision, cap, 'fixture-rate', new Date(Date.now() + 86400000).toISOString()]);
        const r = prep.rows[0].r;
        if (r.error) { const e = new Error('prepare-local-failed'); e.prepareError = String(r.error); throw e; }
        return { operation: { ...r, localFixture: true, sendAuthorized: false } };
      });
    } catch (e) {
      if (e.prepareError) return { error: 409, message: 'تعذر تجهيز عملية البيع المحلية', detail: e.prepareError };
      throw e;
    }
  }

  async listSalesQuotes(user, tenantId, conversationId) {
    const a = await this.access(user, tenantId, 'inbox');
    if (a.error) return a;
    // 114: قدرة التجهيز يؤكدها الخادم من العضوية — الواجهة تُخفي الزر ما لم تصل true صريحة
    return withCtx(this.app, this.tc(user, tenantId), async (c) => ({
      canPrepare: a.role === 'owner',
      quotes: (await c.query(
        `select sq.id, sq.product_id as "productId", sq.qty, sq.unit_price::float8 as "unitPrice", sq.shipping::float8, sq.total::float8,
                sq.missing_fields as "missingFields", sq.collected, sq.source, sq.status, sq.created_at as "createdAt",
                (select json_build_object('id', o.id, 'status', o.status, 'total', o.total::float8)
                 from orders o where o.tenant_id = sq.tenant_id and o.source_quote_id = sq.id
                 order by o.created_at desc, o.id desc limit 1) as "order"
         from sales_quotes sq where sq.conversation_id = $1 order by sq.created_at desc limit 50`, [conversationId])).rows,
    }));
  }

  // --- مخطط المحتوى الأسبوعي: توليد mock موسوم → موافقة مرتبطة بالنص → جدولة محلية (لا نشر فعلي) ---
  // التكرار مع الاحتفاظ بالنتيجة: نفس المفتاح ونفس المحتوى يعيد الخطة الموجودة بلا خصم جديد.
  // Explicit local-only simulator. There is intentionally no live publisher adapter.
  async mockPublish(user, tenantId, action, body = {}) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    if (m.role !== 'owner') return { error: 403, message: 'تفويض محاكاة النشر للمالك فقط' };
    if (action === 'policy') {
      if (typeof body.enabled !== 'boolean' || !Number.isInteger(body.dailyCap)
          || typeof body.startsAt !== 'string' || typeof body.endsAt !== 'string'
          || !/(Z|[+-]\d{2}:\d{2})$/.test(body.startsAt) || !/(Z|[+-]\d{2}:\d{2})$/.test(body.endsAt)
          || !Number.isFinite(Date.parse(body.startsAt)) || !Number.isFinite(Date.parse(body.endsAt)))
        return { error: 400, message: 'تفعيل صريح وسقف صحيح وتواريخ بفرق توقيت صريح مطلوبة' };
    }
    if (action === 'enqueue' && (typeof body.planId !== 'string' || hasNul(body.planId)))
      return { error: 400, message: 'planId مطلوب' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      let r;
      if (action === 'state') r = await c.query('select get_mock_publish_state() r');
      else if (action === 'policy') r = await c.query('select set_mock_publish_policy($1,$2,$3,$4) r', [body.enabled, body.startsAt, body.endsAt, body.dailyCap]);
      else if (action === 'enqueue') r = await c.query('select enqueue_mock_publish_plan($1) r', [body.planId]);
      else if (action === 'run') r = await c.query('select run_mock_publish_due() r');
      else return { error: 400, message: 'عملية غير معروفة' };
      const out = r.rows[0].r;
      return out.error ? { error: out.status404 ? 404 : 400, message: out.error } : out;
    });
  }

  async createManualPlan(user, tenantId, body = {}) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    const { day, caption, idempotencyKey } = body;
    if (typeof day !== 'string' || !/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day) || !Number.isFinite(Date.parse(day+'T00:00:00Z')) || new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day || typeof caption !== 'string' || !caption.trim() || caption.length>8000 || caption.includes('\0') || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(idempotencyKey)) return {error:400,message:'Enter a valid date, text up to 8000 characters and a request key.'};
    const date=new Date(day+'T00:00:00Z'),dayIndex=(date.getUTCDay()+1)%7;
    date.setUTCDate(date.getUTCDate()-dayIndex);
    const weekStart=date.toISOString().slice(0,10),prefix='manualpost:'+createHash('sha256').update(idempotencyKey).digest('hex')+':',key=prefix+createHash('sha256').update(JSON.stringify({day,caption:caption.trim()})).digest('hex');
    return withCtx(this.app,this.tc(user,tenantId),async c=>{
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['manualpost:'+tenantId+':'+idempotencyKey]);
      const old=(await c.query('select id,idempotency_key from content_plans where tenant_id=$1 and left(idempotency_key,$2)=$3',[tenantId,prefix.length,prefix])).rows[0];
      if(old){if(old.idempotency_key!==key)return{error:409,message:'Request key already used for different content. Reload before retrying.'};return{plan:{id:old.id},duplicate:true,localOnly:true,chargedPoints:0};}
      const plan=(await c.query('insert into content_plans(id,tenant_id,week_start,charged_points,idempotency_key) values($1,$2,$3,0,$4) returning id,week_start::text as "weekStart",status',[id('pln'),tenantId,weekStart,key])).rows[0];
      const item=(await c.query('insert into plan_items(id,tenant_id,plan_id,day_index,caption,caption_mock) values($1,$2,$3,$4,$5,false) returning id,status,version',[id('pli'),tenantId,plan.id,dayIndex,caption.trim()])).rows[0];
      return{plan,item,localOnly:true,chargedPoints:0};
    });
  }

  async generatePlan(user, tenantId, { weekStart, idempotencyKey }) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart || '')) return { error: 400, message: 'weekStart بصيغة YYYY-MM-DD مطلوب' };
    if (new Date(weekStart + 'T00:00:00Z').getUTCDay() !== 6) return { error: 400, message: 'بداية الأسبوع يوم سبت' };
    const payloadHash = cryptoHash(JSON.stringify({ weekStart }));
    const charge = await this.deduct(user, tenantId, { actionKey: 'content-plan', idempotencyKey, payloadHash, operation: { kind: 'content-plan' } });
    if (charge.error) return charge;
    if (charge.duplicate) {
      const existing = await this.getPlanByKey(user, tenantId, idempotencyKey);
      if (existing.plan) return { plan: existing.plan, items: existing.items, duplicate: true, balance: charge.balance };
      // خصم بلا نتيجة معمّرة: نافذة انقطاع قابلة للكشف والمطابقة — لا نجاح زائف ولا خصم يتيم
      const op = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        (await c.query('select status from operations where tenant_id=$1 and idempotency_key=$2', [tenantId, idempotencyKey])).rows[0]);
      if (op && op.status === 'charged')
        return { error: 409, message: 'عملية سابقة بنفس المفتاح لم تكتمل (انقطاع محتمل) — تُسوّى يدويًا قبل إعادة المحاولة' };
      return { error: 500, message: 'نتيجة سابقة غير موجودة' };
    }
    try {
      const prods = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        (await c.query(`select id, title, price::float8 as price, stock from products where tenant_id=$1 and status='active' order by created_at desc`, [tenantId])).rows);
      const promptRow = await withCtx(this.app, this.tc(user, tenantId), async (c) =>
        ({p:await this._merchantContextInstruction(c,tenantId,'content')}));
      const provider = getAiProvider();
      const days = await provider.generateWeeklyPlan({ products: prods, instruction: promptRow ? promptRow.p : '' });
      const out = await withCtx(this.app, this.tc(user, tenantId), async (c) => {
        // تحقق استرشادي بلا قفل (UPDATE مسحوب من دور التطبيق): الحارس الحقيقي complete_operation —
        // إن سوّاها المطابق بالاسترداد أثناء التوليد لا يطابق صفًا فتُجهض المعاملة كاملة —
        // لا خطة تُدرج ولا نتيجة تُحفظ بعد استرداد الخصم.
        const op = await c.query('select status from operations where tenant_id=$1 and idempotency_key=$2', [tenantId, idempotencyKey]);
        if (!op.rows[0] || op.rows[0].status !== 'charged') {
          const resolved = new Error('operation already resolved before plan insert');
          resolved.code = 'OP_RESOLVED';
          throw resolved;
        }
        const plan = await c.query(
          `insert into content_plans (id, tenant_id, week_start, charged_points, idempotency_key) values ($1,$2,$3,$4,$5) returning id, week_start::text as "weekStart", status`,
          [id('pln'), tenantId, weekStart, (await this.effPrice('content-plan')).points, idempotencyKey]);
        const items = [];
        for (const d of days) {
          const it = await c.query(
            `insert into plan_items (id, tenant_id, plan_id, day_index, product_id, caption, caption_mock) values ($1,$2,$3,$4,$5,$6,$7)
             returning id, day_index as "dayIndex", caption, status, version`, [id('pli'), tenantId, plan.rows[0].id, d.dayIndex, d.productId, d.caption, d.mock]);
          items.push(it.rows[0]);
        }
        const completed = await c.query('select complete_operation($1,$2,$3) as ok',
          [tenantId, idempotencyKey, JSON.stringify({ planId: plan.rows[0].id })]);
        if (!completed.rows[0].ok) {
          const race = new Error('operation resolved during plan completion');
          race.code = 'OP_RESOLVED';
          throw race;
        }
        return { plan: plan.rows[0], items, mock: true, balance: charge.balance, chargeStatus: PRICE_TABLE['content-plan'].status };
      });
      return out;
    } catch (e) {
      if (e.code === 'OP_RESOLVED')
        return { error: 409, message: 'سُوّيت العملية بالاسترداد أثناء التوليد — أُهملت الخطة المتأخرة ولم يُسلَّم محتوى بلا خصم' };
      try {
        const back = await this.refund(tenantId, { idempotencyKey: refundKey(idempotencyKey), refundOf: idempotencyKey }, null, user ? { userId: user.id, tenantSig: user.sigTenant === tenantId ? user.tenantSig : null, sessionHash: user._sessionHash || null } : null);
        if (!back.error) return { error: 502, message: 'فشل توليد الخطة — استُرد الخصم كاملًا', refunded: true };
      } catch (e2) { /* يسقط للحالة المعلقة */ }
      await withCtx(this.app, this.tc(user, tenantId), (c) =>
        c.query('select suspend_operation($1,$2)', [tenantId, idempotencyKey])).catch(() => {});
      return { error: 500, message: 'فشل توليد الخطة وفشل الاسترداد — الخصم معلق ويحتاج تدخلًا يدويًا', refunded: false, suspended: true };
    }
  }

  // تسوية معرّفة للعمليات العالقة: خصم أُتم ذرّيًا بلا نتيجة (انقطاع أثناء التوليد).
  // القرار الآمن الوحيد بلا نتيجة محفوظة هو الاسترداد بالمبلغ المجمّد — لا تخمين نتيجة.
  async reconcileStuckOperations(user, { olderThanMinutes = 15 } = {}) {
    if (!user.is_platform_admin) return { error: 403, message: 'لمالك المنصة فقط' };
    const stuck = await withCtx(this.platform, { userId: user.id, isPlatform: true }, async (c) =>
      (await c.query(
        `select tenant_id, kind, idempotency_key, charged_points::float8 as pts from operations
         where (status = 'charged' and (lease_expires_at is null or lease_expires_at < now())
                and created_at < now() - ($1 || ' minutes')::interval)
            or status = 'failed_suspended'`, [String(olderThanMinutes)])).rows);
    const resolved = [], failed = [];
    for (const op of stuck) {
      try {
        const back = await this.refund(op.tenant_id, {
          idempotencyKey: refundKey(op.idempotency_key), refundOf: op.idempotency_key, resolvedBy: user.id }, this.platform);
        if (back.error) { failed.push({ key: op.idempotency_key, reason: back.message }); continue; }
        resolved.push({ key: op.idempotency_key, tenant: op.tenant_id, refundedPoints: back.refundedPoints });
      } catch (e) { failed.push({ key: op.idempotency_key, reason: String(e.message || e) }); }
    }
    return { found: stuck.length, resolved, failed, definition: 'عملية عالقة = خصم مكتمل بلا نتيجة محفوظة بعد مهلة، أو استرداد سابق فشل (failed_suspended)؛ التسوية = استرداد بالمبلغ المجمّد' };
  }

  async getPlanByKey(user, tenantId, key) {
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await c.query('select id, week_start::text as "weekStart", status from content_plans where tenant_id=$1 and idempotency_key=$2', [tenantId, key]);
      if (!p.rows[0]) return {};
      const items = await c.query('select id, day_index as "dayIndex", caption, caption_mock as "captionMock", status, version, scheduled_at as "scheduledAt" from plan_items where plan_id=$1 order by day_index', [p.rows[0].id]);
      return { plan: p.rows[0], items: items.rows };
    });
  }

  async contentCalendar(user, tenantId, month) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    if (typeof month !== 'string' || !/^(20[0-9]{2})-(0[1-9]|1[0-2])$/.test(month)) return { error: 400, message: 'شهر غير صالح (YYYY-MM)' };
    return withCtx(this.app, this.tc(user, tenantId), async c => {
      await c.query("set local statement_timeout='3000ms'");
      const r = await c.query(`select i.id,i.plan_id as "planId",i.caption,i.caption_mock as "captionMock",i.status,
        i.scheduled_at as "scheduledAt",to_char(i.scheduled_at at time zone 'Africa/Cairo','YYYY-MM-DD') as day
        from plan_items i join content_plans p on p.id=i.plan_id
        where p.tenant_id=$1 and i.scheduled_at >= ($2::date::timestamp at time zone 'Africa/Cairo')
        and i.scheduled_at < (($2::date + interval '1 month')::timestamp at time zone 'Africa/Cairo')
        order by i.scheduled_at,i.id limit 201`, [tenantId, month+'-01']);
      return { month, timezone:'Africa/Cairo', localOnly:true, items:r.rows.slice(0,200), truncated:r.rows.length>200 };
    });
  }

  async listPlans(user, tenantId, {cursor=null}={}) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    let boundary=null,asOf=new Date().toISOString();const key=createHmac('sha256',orderCursorSecret).update('plans:'+user._sessionHash).digest();
    if(cursor){try{if(typeof cursor!=='string'||cursor.length>2048||cursor.split('.').length!==2)throw Error();const [data,sig]=cursor.split('.'),expected=createHmac('sha256',key).update(data).digest('hex');if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))throw Error();const x=JSON.parse(Buffer.from(data,'base64url'));if(x.tenant!==tenantId||typeof x.asOf!=='string'||Number.isNaN(Date.parse(x.asOf))||typeof x.at!=='string'||Number.isNaN(Date.parse(x.at))||!/^pln_[0-9a-f]{18}$/.test(x.id))throw Error();boundary=x;asOf=x.asOf;}catch{return{error:400,message:'مؤشر خطط غير صالح'};}}

    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query("set local statement_timeout='3000ms'");
      const r = await c.query(
        `select p.id,p.created_at::text as "cursorAt",p.week_start::text as "weekStart",p.status,
                (select count(*)::int from plan_items i where i.plan_id=p.id) as "itemCount",
                case when p.idempotency_key like 'manualpost:%' then (select left(i.caption,120) from plan_items i where i.plan_id=p.id order by i.day_index limit 1) end as "manualCaption",
                case when p.idempotency_key like 'manualpost:%' then (select (p.week_start+i.day_index)::text from plan_items i where i.plan_id=p.id order by i.day_index limit 1) end as "manualDay"
         from content_plans p where p.tenant_id=$4 and p.created_at<=$1::timestamptz and ($2::timestamptz is null or (p.created_at,p.id)<($2::timestamptz,$3::text)) order by p.created_at desc,p.id desc limit 51`, [asOf,boundary?.at||null,boundary?.id||null,tenantId]);
      const rows=r.rows.slice(0,50);let nextCursor=null;if(r.rows.length>50){const last=rows.at(-1),data=Buffer.from(JSON.stringify({tenant:tenantId,asOf,at:last.cursorAt,id:last.id})).toString('base64url');nextCursor=data+'.'+createHmac('sha256',key).update(data).digest('hex');}return{plans:rows.map(({cursorAt,...r})=>r),nextCursor,asOf,hasMore:r.rows.length>50};
    });
  }

  async getPlan(user, tenantId, planId) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await c.query('select id, week_start::text as "weekStart", status from content_plans where id=$1', [planId]);
      if (!p.rows[0]) return { error: 404, message: 'خطة غير موجودة' };
      const items = await c.query(
        `select i.id, i.day_index as "dayIndex", i.caption, i.caption_mock as "captionMock", i.status, i.version,
                i.scheduled_at as "scheduledAt", pr.title as "productTitle"
         from plan_items i left join products pr on pr.id = i.product_id where i.plan_id=$1 order by i.day_index`, [planId]);
      return { plan: p.rows[0], items: items.rows };
    });
  }

  // تعديل نص عنصر يبطل موافقته (يرفع النسخة) ويعيد الخطة مسودة — الموافقة مرتبطة بنسخة النص.
  // قفل بترتيب ثابت (الخطة ثم العنصر) في كل مسارات تعديل/اعتماد/رفض العناصر:
  // يمنع تعشيق «اعتماد خطة يقرأ العناصر» مع «تعديل عنصر يحدّث الخطة»، ويمنع الجمود الدائري.
  async lockPlanAndItem(c, itemId) {
    const own = await c.query('select plan_id from plan_items where id = $1', [itemId]);
    if (!own.rows[0]) return { missing: true };
    const plan = await c.query('select id, status from content_plans where id = $1 for update', [own.rows[0].plan_id]);
    const item = await c.query('select id, status, version from plan_items where id = $1 for update', [itemId]);
    return { plan: plan.rows[0], item: item.rows[0] };
  }

  async editPlanItem(user, tenantId, itemId, { caption, expectedVersion }) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    if (!caption?.trim()) return { error: 400, message: 'النص مطلوب' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const { plan, item, missing } = await this.lockPlanAndItem(c, itemId);
      if (missing) return { error: 404, message: 'عنصر غير موجود' };
      if(expectedVersion!==undefined&&(!Number.isInteger(expectedVersion)||expectedVersion!==item.version))return{error:409,message:'نسخة النص اتغيرت، أعد تحميل الخطة قبل التعديل'};
      // سلوك معرّف: العنصر المجدول (أو خطة مجدولة) لا يُعدّل — الجدولة تجميد للمحتوى
      if (item.status === 'scheduled' || plan.status === 'scheduled')
        return { error: 409, message: 'عنصر مجدول لا يُعدّل' };
      const r = await c.query(
        `update plan_items set caption = $1, caption_mock = false, status = 'pending', scheduled_at = null,
           version = version + 1, approved_by = null, approved_at = null
         where id = $2 returning id, status, version`, [caption.trim(), itemId]);
      await c.query("update content_plans set status = 'draft' where id = $1 and status <> 'draft'", [plan.id]);
      return { item: r.rows[0], approvalInvalidated: true };
    });
  }

  // الاعتماد يلزم رقم النسخة التي راجعها المعتمِد — مراجع قديم على نص تغيّر يُرفض.
  async approvePlanItem(user, tenantId, itemId, { expectedVersion } = {}) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    if (!Number.isInteger(expectedVersion)) return { error: 400, message: 'expectedVersion مطلوب — الاعتماد مرتبط بنسخة النص المراجعة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const { plan, item, missing } = await this.lockPlanAndItem(c, itemId);
      if (missing) return { error: 404, message: 'عنصر غير موجود' };
      if (plan.status === 'scheduled') return { error: 409, message: 'الخطة مجدولة — المحتوى مجمّد' };
      if (item.version !== expectedVersion)
        return { error: 409, message: `النص اتغير منذ مراجعتك (النسخة الحالية ${item.version}) — راجع وأعد الاعتماد` };
      if (item.status === 'approved') return { item: { id: itemId, status: 'approved' }, already: true };
      const r = await c.query(
        `update plan_items set status = 'approved', approved_by = $2, approved_at = now() where id = $1 and status in ('pending','rejected') returning id, status`, [itemId, user.id]);
      if (!r.rowCount) return { error: 409, message: `لا يمكن اعتماد عنصر بحالة ${item.status}` };
      return { item: r.rows[0] };
    });
  }

  // الرفض قرار مراجعة معرّف: عنصر مرفوض لا يحجب اعتماد الخطة ولا يُجدول — يبقى موثقًا بحالته.
  // مرتبط بنسخة النص مثل الاعتماد، ورفض عنصر معتمد يبطل اعتماد الخطة (تعود مسودة).
  async rejectPlanItem(user, tenantId, itemId, { expectedVersion } = {}) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    if (!Number.isInteger(expectedVersion)) return { error: 400, message: 'expectedVersion مطلوب — الرفض مرتبط بنسخة النص المراجعة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const { plan, item, missing } = await this.lockPlanAndItem(c, itemId);
      if (missing) return { error: 404, message: 'عنصر غير موجود' };
      if (plan.status === 'scheduled' || item.status === 'scheduled')
        return { error: 409, message: 'عنصر مجدول لا يُرفض' };
      if (item.version !== expectedVersion)
        return { error: 409, message: `النص اتغير منذ مراجعتك (النسخة الحالية ${item.version}) — راجع وأعد الرفض` };
      if (item.status === 'rejected') return { item: { id: itemId, status: 'rejected' }, already: true };
      const r = await c.query(
        "update plan_items set status = 'rejected', approved_by = null, approved_at = null where id = $1 and status in ('pending','approved') returning id, status", [itemId]);
      if (!r.rowCount) return { error: 409, message: `لا يمكن رفض عنصر بحالة ${item.status}` };
      await c.query("update content_plans set status = 'draft' where id = $1 and status = 'approved'", [plan.id]);
      return { item: r.rows[0], approvalInvalidated: plan.status === 'approved' };
    });
  }

  // اعتماد الخطة يتطلب أن يكون كل عنصر معتمدًا أو مرفوضًا على نصه الحالي.
  async approvePlan(user, tenantId, planId) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await c.query('select id, status from content_plans where id=$1 for update', [planId]);
      if (!p.rows[0]) return { error: 404, message: 'خطة غير موجودة' };
      if (p.rows[0].status === 'approved') return { plan: { id: planId, status: 'approved' }, already: true };
      if (p.rows[0].status === 'scheduled') return { error: 409, message: 'الخطة مجدولة بالفعل' };
      const pending = await c.query("select count(*)::int as n from plan_items where plan_id=$1 and status='pending'", [planId]);
      if (pending.rows[0].n > 0) return { error: 409, message: `${pending.rows[0].n} عناصر بانتظار المراجعة — اعتمدها أو ارفضها أولًا` };
      const r = await c.query("update content_plans set status='approved', approved_by=$2, approved_at=now() where id=$1 returning id, status", [planId, user.id]);
      return { plan: r.rows[0] };
    });
  }

  // الجدولة محلية موسومة فقط — لا نشر خارجي. الموعد 18:00 بتوقيت القاهرة يوم كل عنصر.
  // idempotent: إعادة الجدولة لا تكرر ولا تغيّر المواعيد.
  async schedulePlan(user, tenantId, planId) {
    const a = await this.access(user, tenantId, 'calendar');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await c.query('select id, status, week_start::text as ws from content_plans where id=$1 for update', [planId]);
      if (!p.rows[0]) return { error: 404, message: 'خطة غير موجودة' };
      if (p.rows[0].status === 'scheduled') return { plan: { id: planId, status: 'scheduled' }, already: true };
      if (p.rows[0].status !== 'approved') return { error: 409, message: 'الخطة تحتاج اعتمادًا قبل الجدولة' };
      const ws = p.rows[0].ws.slice(0, 10);
      const past = await c.query(
        `select count(*)::int as n from plan_items
         where plan_id = $1 and status = 'approved'
           and (($2::date + day_index)::text || ' 18:00')::timestamp at time zone 'Africa/Cairo' <= now()`, [planId, ws]);
      if (past.rows[0].n > 0)
        return { error: 409, message: `${past.rows[0].n} عناصر موعدها في الماضي — لا تُجدول مواعيد فائتة؛ عدّل أسبوع الخطة` };
      await c.query(
        `update plan_items set status = 'scheduled',
           scheduled_at = (($1::date + day_index)::text || ' 18:00')::timestamp at time zone 'Africa/Cairo'
         where plan_id = $2 and status = 'approved'`, [ws, planId]);
      await c.query("update content_plans set status='scheduled' where id=$1", [planId]);
      const items = await c.query('select id, day_index as "dayIndex", scheduled_at as "scheduledAt", status from plan_items where plan_id=$1 order by day_index', [planId]);
      return { plan: { id: planId, status: 'scheduled' }, items: items.rows, simulated: true, note: 'جدولة محلية موسومة — لا يوجد نشر خارجي فعلي' };
    });
  }

  // --- أتمتة قواعد الردود (قسم automation): قوالب mock موسومة تقترح ولا تُرسل ---
  async addAutomationRule(user, tenantId, { name, matchText, replyTemplate, scope = 'inbox' }) {
    const a = await this.access(user, tenantId, 'automation');
    if (a.error) return a;
    if (!name?.trim() || !matchText?.trim() || !replyTemplate?.trim())
      return { error: 400, message: 'الاسم ونص المطابقة وقالب الرد مطلوبة' };
    if (!['inbox', 'comments'].includes(scope)) return { error: 400, message: 'نطاق غير معروف' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        'insert into automation_rules (id, tenant_id, name, match_text, reply_template, scope, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id, name, enabled, scope',
        [id('rul'), tenantId, name.trim(), matchText.trim(), replyTemplate.trim(), scope, user.id]);
      return { rule: r.rows[0], note: scope === 'comments'
        ? 'القاعدة تُنشئ مسودة رد آلية على التعليق المطابق — الاعتماد والنشر المحلي فعل بشري صريح، ولا يُرسل شيء خارجيًا'
        : 'القالب يقترح ردًا موسومًا mock على الوارد المحاكى — لا يُرسل للعملاء' };
    });
  }

  async listAutomationRules(user, tenantId) {
    const a = await this.access(user, tenantId, 'automation');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select r.id, r.name, r.match_text as "matchText", r.reply_template as "replyTemplate", r.enabled, r.scope,
                ((select count(*)::int from automation_fires f where f.rule_id = r.id)
               + (select count(*)::int from comment_automation_fires f where f.rule_id = r.id)) as "fireCount"
         from automation_rules r order by r.created_at desc`, []);
      return { rules: r.rows };
    });
  }

  async toggleAutomationRule(user, tenantId, ruleId, enabled) {
    const a = await this.access(user, tenantId, 'automation');
    if (a.error) return a;
    if (typeof enabled !== 'boolean') return { error: 400, message: 'enabled منطقية مطلوبة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query('update automation_rules set enabled = $1 where id = $2 returning id, enabled', [enabled, ruleId]);
      if (!r.rowCount) return { error: 404, message: 'قاعدة غير موجودة' };
      return { rule: r.rows[0] };
    });
  }

  // --- حجز الخدمات (078، قسم bookings): خانات محسوبة + دورة حياة صريحة ---
  // التصميم: docs/service-booking-design.md. تأكيد المنطقة الزمنية بوابة إلزامية أولًا.

  // هل يملك المستخدم الحالي سلطة تأكيد المنطقة (قسم settings)؟ — لبوابة الحجوزات
  async canConfirmTimezone(user, tenantId) {
    const m = await this.membership(user, tenantId);
    if (!m) return { error: 404, message: 'غير موجود' };
    const a = await this.access(user, tenantId, 'settings');
    const tz = await this.admin.query('select timezone, timezone_confirmed_at from tenants where id = $1', [tenantId]);
    return { canConfirm: !a.error, timezone: tz.rows[0]?.timezone, timezoneConfirmed: !!tz.rows[0]?.timezone_confirmed_at };
  }

  async setTenantTimezone(user, tenantId, { timezone }) {
    const a = await this.access(user, tenantId, 'settings');
    if (a.error) return a;
    if (!timezone || !isValidTimezone(timezone)) return { error: 400, message: 'منطقة زمنية غير معروفة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      await c.query('update tenants set timezone = $1, timezone_confirmed_at = now() where id = $2', [timezone, tenantId]);
      return { timezone, confirmed: true };
    });
  }

  async _tenantTz(c, tenantId) {
    const r = await c.query('select timezone, timezone_confirmed_at from tenants where id = $1', [tenantId]);
    return r.rows[0] || {};
  }

  async _serviceProduct(c, tenantId, productId) {
    const r = await c.query(
      `select id, title, price, duration_minutes as "durationMinutes", buffer_minutes as "bufferMinutes",
              capacity_per_slot as "capacityPerSlot", booking_window_days as "bookingWindowDays"
       from products where id = $1 and tenant_id = $2 and kind = 'service' and status = 'active'`, [productId, tenantId]);
    return r.rows[0];
  }

  async _loadAvailability(c, tenantId, productId) {
    const r = await c.query(
      'select id, resource_id as "resourceId", weekday, start_min as "startMin", end_min as "endMin" from service_availability where tenant_id = $1 and product_id = $2 order by weekday, start_min',
      [tenantId, productId]);
    return r.rows;
  }

  // صفوف الجدول الخام لمنتج: نوافذ (بنطاق المورد)، تعتيمات نشطة، حجوزات نشطة — كلها بمورّدها
  async _scheduleRows(c, tenantId, productId) {
    const avail = await this._loadAvailability(c, tenantId, productId);
    const bo = await c.query(
      'select starts_at, ends_at, resource_id as "resourceId" from service_blackouts where tenant_id = $1 and product_id = $2 and active = true and ends_at > now()',
      [tenantId, productId]);
    const busy = await c.query(
      `select id, starts_at, ends_at, resource_id as "resourceId" from bookings where tenant_id = $1 and product_id = $2
       and status in ('pending_confirm','confirmed') and ends_at > now()`, [tenantId, productId]);
    // أحداث خارجية مستوردة (086): تحجب الخانات الجديدة مثل الحجوزات — resource NULL يعني
    // نطاق الخدمة كاملة (كل المسارات) خلافًا لحجوزات NULL القديمة التي تُوزع على مسرب واحد
    const ext = await c.query(
      `select starts_at, ends_at, resource_id as "resourceId" from external_busy_events
       where tenant_id = $1 and product_id = $2 and removed_at is null and ends_at > now()`, [tenantId, productId]);
    return { avail, blackouts: bo.rows, busy: busy.rows, externalBusy: ext.rows };
  }

  // توزيع حتمي محافظ لحجوزات المسرب الضمني (NULL، من قبل وجود الموارد) على المسارب:
  // كل حجز قديم يُسند لأول مسرب بترتيب الموارد له سعة على كامل فترته؛ الفائض يُسند
  // للمسرب الأول (يشغله فوق السعة فيُخفي الخانة) — لا سعة صامتة إضافية عند التحويل أبدًا.
  _laneBusyAllocation(busy, lanes, cap) {
    const perLane = new Map(lanes.map((l) => [l, busy.filter((b) => (b.resourceId || null) === l)]));
    if (lanes[0] === null) return perLane; // مسرب ضمني وحيد: كل الحجوزات NULL أصلًا
    const legacy = busy.filter((b) => !b.resourceId)
      .sort((a, b) => +new Date(a.starts_at ?? a.startsAt) - +new Date(b.starts_at ?? b.startsAt));
    for (const b of legacy) {
      const bs = +new Date(b.starts_at ?? b.startsAt), be = +new Date(b.ends_at ?? b.endsAt);
      let placed = false;
      for (const l of lanes) {
        const taken = perLane.get(l).filter((x) =>
          +new Date(x.starts_at ?? x.startsAt) < be && bs < +new Date(x.ends_at ?? x.endsAt)).length;
        if (taken < cap) { perLane.get(l).push(b); placed = true; break; }
      }
      if (!placed) perLane.get(lanes[0]).push(b);
    }
    return perLane;
  }

  // خانات مسرب واحد (laneId = مورد، أو null للمسرب الضمني):
  // النوافذ الفعّالة = نوافذ المورد المحددة لذلك اليوم إن وجدت، وإلا نوافذ نطاق الخدمة؛
  // التعتيم = نطاق الخدمة + تعتيم المورد؛ الانشغال = حجوزات المسرب + نصيبه من الحجوزات القديمة.
  _laneSlots({ p, timezone, rows, laneId, laneBusy }) {
    const byWd = new Map();
    for (const r of rows.avail) {
      const scope = r.resourceId || null;
      if (scope !== null && scope !== laneId) continue;
      if (!byWd.has(r.weekday)) byWd.set(r.weekday, { wide: [], own: [] });
      byWd.get(r.weekday)[scope === null ? 'wide' : 'own'].push(r);
    }
    const availability = [];
    for (const [weekday, g] of byWd) {
      const eff = (laneId !== null && g.own.length) ? g.own : g.wide;
      for (const w of eff) availability.push({ weekday, start_min: w.startMin, end_min: w.endMin });
    }
    const blackouts = rows.blackouts.filter((b) => !b.resourceId || b.resourceId === laneId);
    const busyOwn = laneBusy ? laneBusy.get(laneId) : rows.busy.filter((b) => (b.resourceId || null) === laneId);
    const ext = (rows.externalBusy || []).filter((b) => !b.resourceId || b.resourceId === laneId);
    const busy = [...busyOwn, ...ext];
    return computeSlots({ durationMinutes: p.durationMinutes, bufferMinutes: p.bufferMinutes,
      capacityPerSlot: p.capacityPerSlot, windowDays: p.bookingWindowDays,
      availability, blackouts, busy, timezone });
  }

  // دمج خانات المسارب للعرض: المتبقي = مجموع المتبقي على المسارب التي تعرض اللحظة نفسها
  _mergeLaneSlots(perLane) {
    const map = new Map();
    for (const slots of perLane)
      for (const sl of slots) {
        const cur = map.get(sl.startsAt);
        if (cur) cur.remaining += sl.remaining; else map.set(sl.startsAt, { ...sl });
      }
    return [...map.values()].sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1));
  }

  async setServiceAvailability(user, tenantId, productId, { windows, resourceId = null }) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (!Array.isArray(windows)) return { error: 400, message: 'النوافذ مطلوبة' };
    if (windows.length > 21) return { error: 400, message: 'عدد النوافذ يتجاوز الحد' };
    for (const w of windows) {
      if (!Number.isInteger(w.weekday) || w.weekday < 0 || w.weekday > 6 ||
          !Number.isInteger(w.startMin) || !Number.isInteger(w.endMin) ||
          w.startMin < 0 || w.endMin > 1440 || w.startMin >= w.endMin)
        return { error: 400, message: 'نافذة غير صالحة' };
    }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      if (resourceId) {
        const own = await c.query('select 1 from service_resources where tenant_id = $1 and product_id = $2 and id = $3', [tenantId, productId, resourceId]);
        if (!own.rowCount) return { error: 404, message: 'مورد غير موجود' };
      }
      // قفل المنتج نفسه المستخدم في إنشاء الحجز: تغيير الجدول يتسلسل مع فحص+إدراج الحجوزات
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + productId]);
      // النطاق محدد بالمورد: استبدال نوافذ هذا النطاق فقط (NULL = نطاق الخدمة كاملة)
      await c.query('delete from service_availability where tenant_id = $1 and product_id = $2 and resource_id is not distinct from $3', [tenantId, productId, resourceId]);
      for (const w of windows)
        await c.query('insert into service_availability (id, tenant_id, product_id, resource_id, weekday, start_min, end_min) values ($1,$2,$3,$4,$5,$6,$7)',
          [id('sav'), tenantId, productId, resourceId, w.weekday, w.startMin, w.endMin]);
      return { windows: await this._loadAvailability(c, tenantId, productId) };
    });
  }

  async getServiceSetup(user, tenantId, productId) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      const bo = await c.query(
        `select id, resource_id as "resourceId", starts_at as "startsAt", ends_at as "endsAt", reason, active from service_blackouts
         where tenant_id = $1 and product_id = $2 order by starts_at`, [tenantId, productId]);
      const tz = await this._tenantTz(c, tenantId);
      return { product: p, windows: await this._loadAvailability(c, tenantId, productId), blackouts: bo.rows,
               timezone: tz.timezone, timezoneConfirmed: !!tz.timezone_confirmed_at };
    });
  }

  async addServiceBlackout(user, tenantId, productId, { startsAt, endsAt, reason = '', resourceId = null }) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    // قيم بلا إزاحة (datetime-local) تُفسَّر بتوقيت التاجر — لكن فقط بعد تأكيده الصريح (409 قبلها).
    // قيم بإزاحة صريحة مستقلة عن المنطقة وتمر دون اشتراط التأكيد.
    const hasOffset = (v) => /([zZ]|[+-]\d{2}:?\d{2})$/.test(String(v || ''));
    const tzr = await this.admin.query('select timezone, timezone_confirmed_at from tenants where id = $1', [tenantId]);
    const trow = tzr.rows[0] || {};
    const mtz = isValidTimezone(trow.timezone || '') ? trow.timezone : 'Africa/Cairo';
    if ((!hasOffset(startsAt) || !hasOffset(endsAt)) && !trow.timezone_confirmed_at)
      return { error: 409, code: 'timezone_unconfirmed', message: 'أكّد المنطقة الزمنية أولًا من بوابة الحجوزات' };
    const parseWhen = (v) => {
      const str = String(v || '');
      if (hasOffset(str)) { const d = new Date(str); return isNaN(+d) ? null : d; }
      const mm = str.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
      if (!mm) { const d = new Date(str); return isNaN(+d) ? null : d; }
      const ms = wallToUtcMs(+mm[1], +mm[2], +mm[3], (+mm[4]) * 60 + (+mm[5]), mtz);
      return ms === null ? 'GAP' : new Date(ms);
    };
    const s = parseWhen(startsAt), e = parseWhen(endsAt);
    if (s === 'GAP' || e === 'GAP') return { error: 400, code: 'dst_gap', message: 'هذا الوقت غير موجود في منطقتك الزمنية بسبب التوقيت الصيفي — اختر وقتًا آخر' };
    if (!s || !e || s >= e) return { error: 400, message: 'فترة غير صالحة' };
    if (String(reason).length > 200) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      if (resourceId) {
        const own = await c.query('select 1 from service_resources where tenant_id = $1 and product_id = $2 and id = $3', [tenantId, productId, resourceId]);
        if (!own.rowCount) return { error: 404, message: 'مورد غير موجود' };
      }
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + productId]);
      const r = await c.query(
        `insert into service_blackouts (id, tenant_id, product_id, resource_id, starts_at, ends_at, reason) values ($1,$2,$3,$4,$5,$6,$7)
         returning id, resource_id as "resourceId", starts_at as "startsAt", ends_at as "endsAt", reason, active`,
        [id('sbo'), tenantId, productId, resourceId, s.toISOString(), e.toISOString(), String(reason)]);
      return { blackout: r.rows[0] };
    });
  }

  async _activeResources(c, tenantId, productId) {
    const r = await c.query(
      'select id, name from service_resources where tenant_id = $1 and product_id = $2 and active = true order by created_at',
      [tenantId, productId]);
    return r.rows;
  }

  // اكتشاف الخدمات بنطاق الحجوزات: حقول ضرورية فقط، بلا فتح كتالوج المنتجات كاملًا
  async listServiceCatalog(user, tenantId) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select id, title, duration_minutes as "durationMinutes" from products
         where tenant_id = $1 and kind = 'service' order by created_at`, [tenantId]);
      return { services: r.rows };
    });
  }

  // سجل موارد الخدمة (دكاترة/موظفون/غرف) — المرحلة 1: السجل فقط، محرك الخانات لكل مورد لاحقًا
  async listResources(user, tenantId, productId) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select id, name, active, created_at as "createdAt" from service_resources
         where tenant_id = $1 and product_id = $2 order by created_at`, [tenantId, productId]);
      return { resources: r.rows };
    });
  }

  async addResource(user, tenantId, productId, { name }) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    const nm = String(name || '').trim();
    if (!nm || nm.length > 120) return { error: 400, message: 'اسم المورد مطلوب (بحد أقصى 120 حرفًا)' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + productId]);
      const r = await c.query(
        `insert into service_resources (id, tenant_id, product_id, name) values ($1,$2,$3,$4)
         returning id, name, active, created_at as "createdAt"`,
        [id('srs'), tenantId, productId, nm]);
      return { resource: r.rows[0] };
    });
  }

  async setResourceActive(user, tenantId, resourceId, active) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (typeof active !== 'boolean') return { error: 400, message: 'active منطقية مطلوبة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const own = await c.query('select product_id from service_resources where id = $1 and tenant_id = $2', [resourceId, tenantId]);
      if (!own.rows[0]) return { error: 404, message: 'مورد غير موجود' };
      // قفل منتج المورد: التفعيل/التعطيل يتسلسل مع إنشاء الحجوزات على نفس المنتج
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + own.rows[0].product_id]);
      const r = await c.query(
        'update service_resources set active = $1 where id = $2 and tenant_id = $3 returning id, active',
        [active, resourceId, tenantId]);
      if (!r.rowCount) return { error: 404, message: 'مورد غير موجود' };
      // التعطيل لا يلغي شيئًا تلقائيًا — نُظهر عدد الحجوزات القادمة المتأثرة للتاجر
      let affectedFutureBookings = 0;
      if (!active) {
        const n = await c.query(
          `select count(*)::int c from bookings where tenant_id = $1 and resource_id = $2
           and status in ('pending_confirm','confirmed') and ends_at > now()`,
          [tenantId, resourceId]);
        affectedFutureBookings = n.rows[0].c;
      }
      return { resource: r.rows[0], affectedFutureBookings };
    });
  }

  async toggleServiceBlackout(user, tenantId, blackoutId, active) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (typeof active !== 'boolean') return { error: 400, message: 'active منطقية مطلوبة' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const own = await c.query('select product_id from service_blackouts where id = $1 and tenant_id = $2', [blackoutId, tenantId]);
      if (!own.rows[0]) return { error: 404, message: 'فترة غير موجودة' };
      // قفل منتج الفترة: التفعيل/التعطيل يتسلسل مع إنشاء الحجوزات على نفس المنتج
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + own.rows[0].product_id]);
      const r = await c.query('update service_blackouts set active = $1 where id = $2 and tenant_id = $3 returning id, active', [active, blackoutId, tenantId]);
      if (!r.rows[0]) return { error: 404, message: 'فترة غير موجودة' };
      return { blackout: r.rows[0] };
    });
  }

  // الخانات تُحسب لحظة الطلب: توافر أسبوعي ناقص التعتيم ناقص الحجوزات النشطة
  async listServiceSlots(user, tenantId, productId) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      const tz = await this._tenantTz(c, tenantId);
      if (!tz.timezone_confirmed_at)
        return { error: 409, message: 'أكّد المنطقة الزمنية من الإعدادات أولًا — لا حجز بمنطقة مفترضة', code: 'timezone_unconfirmed' };
      const resources = await this._activeResources(c, tenantId, productId);
      const rows = await this._scheduleRows(c, tenantId, productId);
      const lanes = resources.length ? resources.map((r) => r.id) : [null];
      const laneBusy = this._laneBusyAllocation(rows.busy, lanes, p.capacityPerSlot);
      const slots = this._mergeLaneSlots(lanes.map((laneId) => this._laneSlots({ p, timezone: tz.timezone, rows, laneId, laneBusy })));
      return { slots, timezone: tz.timezone, computed: true };
    });
  }

  // إنشاء حجز: التحقق من الخانة يعاد لحظة الإنشاء — لا وثوق بعرض سابق
  async createBooking(user, tenantId, { productId, customerName, phone, startsAt, externalEventId, resourceId }) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (!productId || !customerName?.trim() || !phone?.trim() || !startsAt || !externalEventId)
      return { error: 400, message: 'الخدمة والعميل والهاتف والخانة ومعرّف الحدث مطلوبة' };
    if (String(customerName).length > 120 || String(phone).length > 40) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    const startsMs = +new Date(startsAt);
    if (isNaN(startsMs)) return { error: 400, message: 'خانة غير صالحة' };
    try {
      return await withCtx(this.app, this.tc(user, tenantId), async (c) => this._createBookingCore(c, tenantId, { productId, customerName, phone, startsMs, resourceId, externalEventId }));
    } catch (e) {
      if (e.code === '23505') return { error: 409, message: 'الحدث مسجل مسبقًا' };
      throw e;
    }
  }

  // قلب إنشاء الحجز المشترك: مسار التاجر (جلسة) ومسار القناة (مفتاح موقَّع) — نفس القفل
  // ونفس إعادة الحساب ونفس البوابات؛ provenance نسب تتبع فقط ولا يفوّض شيئًا (084).
  async _createBookingCore(c, tenantId, { productId, customerName, phone, startsMs, resourceId, externalEventId, expect = null, provenance = null }) {
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + productId]);
        const p = await this._serviceProduct(c, tenantId, productId);
        if (!p) return { error: 404, message: 'خدمة غير موجودة' };
        // 108 (مراجعة 152): الشروط الحية يجب أن تطابق ما وافق عليه المتسوق
        // بالضبط لحظة الالتزام — الفحص داخل قفل المنتج نفسه الذي يُسلسل السعة
        // فيغلق السباق بين التخطيط والتنفيذ. السعر والمدة (وقت النهاية) من
        // الشروط: تغيّر أيهما = 409 بلا أي كتابة.
        if (expect && (Number(p.price) !== Number(expect.price) || p.durationMinutes !== expect.durationMinutes))
          return { error: 409, code: 'terms_changed', message: 'شروط الخدمة اتغيرت بعد عرضها على العميل — أعد عرضها وانتظر موافقة جديدة' };
        const tz = await this._tenantTz(c, tenantId);
        if (!tz.timezone_confirmed_at)
          return { error: 409, message: 'أكّد المنطقة الزمنية من الإعدادات أولًا — لا حجز بمنطقة مفترضة', code: 'timezone_unconfirmed' };
        const endsMs = startsMs + p.durationMinutes * 60000;
        // المسارب: كل مورد نشط مسرب بسعة capacityPerSlot وجدوله الخاص؛ بلا موارد = مسرب ضمني واحد
        const resources = await this._activeResources(c, tenantId, productId);
        const rows = await this._scheduleRows(c, tenantId, productId);
        const laneIds = resources.length ? resources.map((r) => r.id) : [null];
        const laneBusy = this._laneBusyAllocation(rows.busy, laneIds, p.capacityPerSlot);
        // إعادة حساب خانة كل مسرب: الخانة المطلوبة يجب أن تكون معروضة بمتبقٍّ على المسرب المختار
        // (computeSlots يخصم حجوزات pending+confirmed للمسرب + نصيبه من القديمة — الإشغال يُحجز عند الإنشاء تحت قفل المنتج)
        const laneOffers = (laneId) =>
          this._laneSlots({ p, timezone: tz.timezone, rows, laneId, laneBusy }).some((sl) => +new Date(sl.startsAt) === startsMs);
        let laneId = null;
        if (resources.length) {
          if (resourceId) {
            const res = resources.find((r) => r.id === resourceId);
            if (!res) return { error: 404, message: 'مورد غير موجود أو غير نشط' };
            if (!laneOffers(res.id)) return { error: 409, message: 'الخانة لم تعد متاحة لهذا المورد' };
            laneId = res.id;
          } else {
            for (const res of resources) { if (laneOffers(res.id)) { laneId = res.id; break; } }
            if (!laneId) return { error: 409, message: 'الخانة لم تعد متاحة' };
          }
        } else {
          if (resourceId) return { error: 404, message: 'مورد غير موجود أو غير نشط' };
          if (!laneOffers(null)) return { error: 409, message: 'الخانة لم تعد متاحة' };
        }
        const r = await c.query(
          `insert into bookings (id, tenant_id, product_id, resource_id, customer_name, phone, starts_at, ends_at, external_event_id,
                                 source_channel_id, source_conversation_id, shopper_handle, source_offer_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           returning id, resource_id as "resourceId", starts_at as "startsAt", ends_at as "endsAt", status,
                     source_channel_id as "sourceChannelId", source_conversation_id as "sourceConversationId",
                     shopper_handle as "shopperHandle", source_offer_id as "sourceOfferId"`,
          [id('bkg'), tenantId, productId, laneId, customerName.trim(), phone.trim(), new Date(startsMs).toISOString(), new Date(endsMs).toISOString(), String(externalEventId),
           provenance ? provenance.channelId : null, provenance ? provenance.conversationId : null,
           provenance && provenance.shopperHandle ? provenance.shopperHandle : null, provenance && provenance.offerId ? provenance.offerId : null]);
        return { booking: r.rows[0], timezone: tz.timezone };
  }

  // --- التقويم الخارجي (086): مصادر مستورد محلي موسوم + استيراد idempotent + تسوية مرئية ---
  async addExternalCalendarSource(user, tenantId, productId, { resourceId = null, label = '' } = {}) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (String(label).length > 120) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const p = await this._serviceProduct(c, tenantId, productId);
      if (!p) return { error: 404, message: 'خدمة غير موجودة' };
      if (resourceId) {
        const own = await c.query('select 1 from service_resources where tenant_id=$1 and product_id=$2 and id=$3', [tenantId, productId, resourceId]);
        if (!own.rowCount) return { error: 404, message: 'مورد غير موجود' };
      }
      const r = await c.query(
        `insert into external_calendar_sources (id, tenant_id, product_id, resource_id, label)
         values ($1,$2,$3,$4,$5) returning id, product_id as "productId", resource_id as "resourceId", label, kind, created_at as "createdAt"`,
        [id('ecs'), tenantId, productId, resourceId, String(label)]);
      return { source: r.rows[0] };
    });
  }

  async listExternalCalendarSources(user, tenantId, productId) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select id, product_id as "productId", resource_id as "resourceId", label, kind, created_at as "createdAt"
         from external_calendar_sources where product_id = $1 order by created_at`, [productId]);
      return { sources: r.rows };
    });
  }

  // الاستيراد بلغة اللقطة الكاملة لكل مصدر (مراجعة 122): كل ملف يستبدل مجموعة أحداث
  // المصدر — حدث جديد يُدرج، تغيّر توقيته يُحدّث الفترة (لا «مكرر» صامت)، وحُذف من
  // الملف أو أُلغي (STATUS:CANCELLED) يُزال حجبه بـ removed_at (الصف وبنوده المحسومة
  // تبقى للتدقيق). البنود المفتوحة تُعاد تقييمًا عند كل تغيير: ما لم يعد متداخلًا
  // يُغلق بملاحظة نظام صريحة، والتداخلات الجديدة تفتح بنودًا. البند المحسوم سابقًا
  // لنفس الزوج (حجز×حدث) لا يُعاد فتحه — قرار التاجر على ذلك الزوج قائم وموثق.
  async importExternalCalendar(user, tenantId, sourceId, { icsText }) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    let events;
    try { events = parseIcsFixture(icsText); } catch (e) { return { error: 400, message: e.message }; }
    const dupUid = new Set();
    for (const e of events) { if (dupUid.has(e.uid)) return { error: 400, message: 'تكرار UID داخل الملف' }; dupUid.add(e.uid); }
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const src = (await c.query(
        'select id, product_id as "productId", resource_id as "resourceId" from external_calendar_sources where id = $1 and tenant_id = $2',
        [sourceId, tenantId])).rows[0];
      if (!src) return { error: 404, message: 'مصدر غير موجود' };
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + src.productId]);
      const stored = (await c.query(
        'select id, external_event_id as uid, starts_at, ends_at, removed_at from external_busy_events where tenant_id=$1 and source_id=$2',
        [tenantId, sourceId])).rows;
      const storedByUid = new Map(stored.map((r) => [r.uid, r]));
      const live = events.filter((e) => !e.cancelled);
      const liveUids = new Set(live.map((e) => e.uid));
      let imported = 0, updated = 0, unchanged = 0, removed = 0, conflictsOpened = 0, conflictsClosed = 0;
      const overlappingBookings = async (startsAt, endsAt) => src.resourceId
        ? (await c.query(
            `select id, starts_at, ends_at from bookings where tenant_id=$1 and product_id=$2 and status in ('pending_confirm','confirmed')
             and starts_at < $4 and $3 < ends_at and (resource_id = $5 or resource_id is null)`,
            [tenantId, src.productId, startsAt, endsAt, src.resourceId])).rows
        : (await c.query(
            `select id, starts_at, ends_at from bookings where tenant_id=$1 and product_id=$2 and status in ('pending_confirm','confirmed')
             and starts_at < $4 and $3 < ends_at`,
            [tenantId, src.productId, startsAt, endsAt])).rows;
      // فتح بند (مراجعة 123+124): يُقمع فقط إن وُجد بند مفتوح للزوج، أو حسم تاجر
      // سابق على وقائع التعارض نفسها بالضبط — فترة الحدث وفترة الحجز معًا. الإغلاق
      // الآلي (system) لا يقمع أبدًا: عودة التعارض نفسه بعده تُثار من جديد، وتحرّك
      // الحجز أو الحدث منذ الحسم يجعل التعارض جديدًا ماديًا يفتح بندًا مستقلًا.
      const openConflicts = async (busyId, startsAt, endsAt) => {
        for (const b of await overlappingBookings(startsAt, endsAt)) {
          const prior = (await c.query(
            `select status, resolved_by, event_starts_at, event_ends_at, booking_starts_at, booking_ends_at
             from booking_reconciliation where tenant_id=$1 and booking_id=$2 and busy_event_id=$3`,
            [tenantId, b.id, busyId])).rows;
          if (prior.some((r) => r.status === 'open')) continue;
          const sameAdjudicated = prior.some((r) => r.resolved_by === 'merchant' && r.event_starts_at && r.booking_starts_at
            && +new Date(r.event_starts_at) === +new Date(startsAt) && +new Date(r.event_ends_at) === +new Date(endsAt)
            && +new Date(r.booking_starts_at) === +new Date(b.starts_at) && +new Date(r.booking_ends_at) === +new Date(b.ends_at));
          if (sameAdjudicated) continue;
          const item = await c.query(
            `insert into booking_reconciliation (id, tenant_id, booking_id, busy_event_id, event_starts_at, event_ends_at, booking_starts_at, booking_ends_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (booking_id, busy_event_id) where status = 'open' do nothing returning id`,
            [id('rec'), tenantId, b.id, busyId, startsAt, endsAt, b.starts_at, b.ends_at]);
          if (item.rowCount) conflictsOpened++;
        }
      };
      const closeStale = async (busyId, note) => {
        const r = await c.query(
          `update booking_reconciliation set status='dismissed', resolved_at=now(), resolution_note=$3, resolved_by='system'
           where tenant_id=$1 and busy_event_id=$2 and status='open'`, [tenantId, busyId, note]);
        conflictsClosed += r.rowCount;
      };
      for (const ev of live) {
        const ex = storedByUid.get(ev.uid);
        if (ex && ex.removed_at) {
          // عودة حدث سبقت إزالته: إحياء الصف نفسه (يحفظ هوية الحدث وبنوده المحسومة)
          await c.query('update external_busy_events set removed_at=null, starts_at=$3, ends_at=$4, summary=$5 where id=$1 and tenant_id=$2',
            [ex.id, tenantId, ev.startsAt, ev.endsAt, ev.summary]);
          imported++;
          await openConflicts(ex.id, ev.startsAt, ev.endsAt);
          continue;
        }
        if (!ex) {
          const ins = await c.query(
            `insert into external_busy_events (id, tenant_id, source_id, product_id, resource_id, external_event_id, starts_at, ends_at, summary)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
            [id('ebx'), tenantId, sourceId, src.productId, src.resourceId, ev.uid, ev.startsAt, ev.endsAt, ev.summary]);
          imported++;
          await openConflicts(ins.rows[0].id, ev.startsAt, ev.endsAt);
          continue;
        }
        const sameTimes = +new Date(ex.starts_at) === +new Date(ev.startsAt) && +new Date(ex.ends_at) === +new Date(ev.endsAt);
        if (sameTimes) {
          // الحدث لم يتغيّر لكن طرف الحجز قد يكون تحرّك منذ الاستيراد السابق —
          // أعد التقييم دومًا؛ القمع (بند مفتوح/حسم تاجر مطابق) يمنع أي تكرار
          unchanged++;
          await openConflicts(ex.id, ev.startsAt, ev.endsAt);
          continue;
        }
        // تغيّر التوقيت: تحديث الفترة ثم إعادة تقييم — الفترة القديمة تُحرَّر والجديدة تُحجب
        await c.query('update external_busy_events set starts_at=$3, ends_at=$4, summary=$5 where id=$1 and tenant_id=$2',
          [ex.id, tenantId, ev.startsAt, ev.endsAt, ev.summary]);
        updated++;
        // بنود مفتوحة لم تعد متداخلة بالفترة الجديدة تُغلق بملاحظة نظام
        const openItems = (await c.query(
          `select r.id, b.starts_at, b.ends_at from booking_reconciliation r join bookings b on b.id = r.booking_id and b.tenant_id = r.tenant_id
           where r.tenant_id=$1 and r.busy_event_id=$2 and r.status='open'`, [tenantId, ex.id])).rows;
        for (const oi of openItems) {
          const overlaps = +new Date(ev.startsAt) < +new Date(oi.ends_at) && +new Date(oi.starts_at) < +new Date(ev.endsAt);
          if (!overlaps) {
            await c.query(
              `update booking_reconciliation set status='dismissed', resolved_at=now(), resolved_by='system',
               resolution_note='أُغلق آليًا: تغيّر توقيت الحدث الخارجي ولم يعد متداخلًا' where id=$1`, [oi.id]);
            conflictsClosed++;
          }
        }
        await openConflicts(ex.id, ev.startsAt, ev.endsAt);
      }
      // الإزالة: غائب عن الملف أو ملغى — يُزال حجبه وتُغلق بنوده المفتوحة بملاحظة نظام
      for (const row of stored) {
        if (liveUids.has(row.uid) || row.removed_at) continue;
        await c.query('update external_busy_events set removed_at=now() where id=$1 and tenant_id=$2', [row.id, tenantId]);
        removed++;
        await closeStale(row.id, 'أُغلق آليًا: الحدث الخارجي أُزيل من المصدر أو أُلغي');
      }
      return { imported, updated, unchanged, removed, conflictsOpened, conflictsClosed };
    });
  }

  async listReconciliationItems(user, tenantId, { status = 'open' } = {}) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const r = await c.query(
        `select r.id, r.status, r.kind, r.resolution_note as "resolutionNote", r.created_at as "createdAt", r.resolved_at as "resolvedAt",
                b.id as "bookingId", b.product_id as "productId", b.customer_name as "customerName", b.starts_at as "bookingStartsAt", b.status as "bookingStatus",
                e.starts_at as "busyStartsAt", e.ends_at as "busyEndsAt", e.summary as "busySummary", s.label as "sourceLabel"
         from booking_reconciliation r
         join bookings b on b.id = r.booking_id and b.tenant_id = r.tenant_id
         join external_busy_events e on e.id = r.busy_event_id
         join external_calendar_sources s on s.id = e.source_id
         where r.status = $1 order by r.created_at desc limit 100`, [String(status)]);
      return { items: r.rows };
    });
  }

  // حسم بند: dismiss (ملاحظة) / cancel (إلغاء الحجز بسبب) / rebook (نقل لخانة متاحة
  // محسوبة باستثناء الحجز نفسه). بعد النقل تُعاد تقييم بنود الحجز المفتوحة: ما لم يعد
  // متداخلًا يُغلق بملاحظة نظام، وما زال متداخلًا يبقى مفتوحًا — لا إخفاء صامت.
  async resolveReconciliation(user, tenantId, itemId, action, { note = '', startsAt = null } = {}) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    if (!['dismiss', 'cancel', 'rebook'].includes(action)) return { error: 400, message: 'إجراء غير معروف' };
    if (String(note).length > 200) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const cur = await c.query(
        `select r.id, r.status, r.booking_id as "bookingId", b.product_id as "productId", b.status as "bookingStatus", b.resource_id as "resourceId"
         from booking_reconciliation r join bookings b on b.id = r.booking_id and b.tenant_id = r.tenant_id
         where r.id = $1 and r.tenant_id = $2`, [itemId, tenantId]);
      let it = cur.rows[0];
      if (!it) return { error: 404, message: 'البند غير موجود' };
      if (it.status !== 'open') return { error: 409, message: 'البند محسوم مسبقًا' };
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + it.productId]);
      // Reads made before waiting are not authority to move the booking. Lock and
      // re-read both rows so concurrent resolution or lifecycle changes are seen.
      const locked = await c.query(
        `select r.id, r.status, r.booking_id as "bookingId", b.product_id as "productId", b.status as "bookingStatus", b.resource_id as "resourceId"
         from booking_reconciliation r join bookings b on b.id=r.booking_id and b.tenant_id=r.tenant_id
         where r.id=$1 and r.tenant_id=$2 for update of r,b`, [itemId, tenantId]);
      it=locked.rows[0];
      if(!it)return {error:404,message:'البند غير موجود'};
      if(it.status!=='open')return {error:409,message:'البند محسوم مسبقًا'};
      const close = (st, n) => c.query(
        `update booking_reconciliation r set status=$3, resolution_note=$4, resolved_at=now(), resolved_by='merchant'
         where r.id=$1 and r.tenant_id=$2`,
        [itemId, tenantId, st, String(n)]);
      if (action === 'dismiss') {
        await close('dismissed', note);
        return { item: { id: itemId, status: 'dismissed' } };
      }
      if (!['pending_confirm', 'confirmed'].includes(it.bookingStatus))
        return { error: 409, message: 'الحجز منتهٍ — الحسم المتاح: إغلاق بملاحظة' };
      if (action === 'cancel') {
        const r = await c.query(
          `update bookings set status='canceled', canceled_at=now(), cancel_reason=$3
           where id=$1 and tenant_id=$2 and status in ('pending_confirm','confirmed') returning id`,
          [it.bookingId, tenantId, String(note || 'تعارض مع تقويم خارجي مستورد')]);
        if (!r.rowCount) return { error: 409, message: 'تعذر الإلغاء' };
        await close('canceled', note);
        return { item: { id: itemId, status: 'canceled' }, booking: { id: it.bookingId, status: 'canceled' } };
      }
      // rebook
      const startsMs = +new Date(startsAt);
      if (!startsAt || isNaN(startsMs)) return { error: 400, message: 'الخانة الجديدة مطلوبة' };
      const p = await this._serviceProduct(c, tenantId, it.productId);
      const tz = await this._tenantTz(c, tenantId);
      const rows = await this._scheduleRows(c, tenantId, it.productId);
      // استبعاد الحجز نفسه من الإشغال: خانته الحالية ليست خصمًا عليه
      const rows2 = { ...rows, busy: rows.busy.filter((x) => x.id !== it.bookingId) };
      const resources = await this._activeResources(c, tenantId, it.productId);
      const laneIds = resources.length ? resources.map((r2) => r2.id) : [null];
      const laneBusy = this._laneBusyAllocation(rows2.busy, laneIds, p.capacityPerSlot);
      const offers = (laneId) => this._laneSlots({ p, timezone: tz.timezone, rows: rows2, laneId, laneBusy })
        .some((sl) => +new Date(sl.startsAt) === startsMs);
      let targetLane = null;
      if (resources.length) {
        if (it.resourceId) {
          if (!offers(it.resourceId)) return { error: 409, message: 'الخانة الجديدة غير متاحة لهذا المورد' };
          targetLane = it.resourceId;
        } else {
          for (const r2 of resources) { if (offers(r2.id)) { targetLane = r2.id; break; } }
          if (!targetLane) return { error: 409, message: 'الخانة الجديدة غير متاحة' };
        }
      } else {
        if (!offers(null)) return { error: 409, message: 'الخانة الجديدة غير متاحة' };
      }
      const endsMs = startsMs + p.durationMinutes * 60000;
      await c.query('update bookings set starts_at=$3, ends_at=$4, resource_id=$5 where id=$1 and tenant_id=$2',
        [it.bookingId, tenantId, new Date(startsMs).toISOString(), new Date(endsMs).toISOString(), targetLane]);
      await close('rebooked', note);
      // إغلاق بنود لم تعد متداخلة بعد النقل — بملاحظة نظام صريحة، وما تداخل يبقى مفتوحًا
      const others = await c.query(
        `select r.id, e.starts_at, e.ends_at from booking_reconciliation r
         join external_busy_events e on e.id = r.busy_event_id
         where r.tenant_id=$1 and r.booking_id=$2 and r.status='open' and r.id <> $3`,
        [tenantId, it.bookingId, itemId]);
      let autoClosed = 0;
      for (const o of others.rows) {
        const overlaps = +new Date(o.starts_at) < endsMs && startsMs < +new Date(o.ends_at);
        if (!overlaps) {
          await c.query(
            `update booking_reconciliation r set status='dismissed', resolved_at=now(), resolved_by='system',
             resolution_note='أُغلق آليًا: لم يعد الحجز متداخلًا بعد إعادة الجدولة' where r.id=$1`, [o.id]);
          autoClosed++;
        }
      }
      return { item: { id: itemId, status: 'rebooked' }, booking: { id: it.bookingId, startsAt: new Date(startsMs).toISOString(), resourceId: targetLane }, autoClosed };
    });
  }

  async transitionBooking(user, tenantId, bookingId, action, { reason = '' } = {}) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    const allowed = { confirm: ['pending_confirm', 'confirmed'], complete: ['confirmed', 'completed'],
                      noShow: ['confirmed', 'no_show'], cancel: null }; // cancel: أي غير منتهٍ
    if (!allowed[action] && action !== 'cancel') return { error: 400, message: 'إجراء غير معروف' };
    if (String(reason).length > 200) return { error: 400, message: 'تجاوز الحد الأقصى للطول' };
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      const cur = await c.query('select id, product_id, resource_id, starts_at, ends_at, status from bookings where id = $1 and tenant_id = $2', [bookingId, tenantId]);
      const b = cur.rows[0];
      if (!b) return { error: 404, message: 'الحجز غير موجود' };
      if (action === 'cancel') {
        if (!['pending_confirm', 'confirmed'].includes(b.status)) return { error: 409, message: 'لا يمكن إلغاء حجز منتهٍ' };
        const r = await c.query(
          `update bookings set status = 'canceled', canceled_at = now(), cancel_reason = $3
           where id = $1 and tenant_id = $2 and status in ('pending_confirm','confirmed') returning id`,
          [bookingId, tenantId, String(reason)]);
        if (!r.rowCount) return { error: 409, message: 'تعذر الإلغاء' };
        return { booking: { id: bookingId, status: 'canceled' } };
      }
      const [from, to] = allowed[action];
      if (action === 'confirm') {
        // بوابة السعة التسلسلية عند التأكيد — نمط 040: قفل استشاري ثم عدّ تداخل
        // السعة لكل مسرب مورد (NULL = المسرب الضمني): تأكيد متوازٍ على مسربين مختلفين مسموح
        // القفل على المسرب كاملًا (بلا starts_at): بدايات متداخلة غير متساوية تتسلسل أيضًا
        await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['book:' + tenantId + ':' + b.product_id + ':' + (b.resource_id || '~')]);
        const capRow = await c.query(
          `select p.capacity_per_slot as cap,
                  (select count(*)::int from bookings x where x.tenant_id = $1 and x.product_id = $2
                   and x.resource_id is not distinct from $5
                   and x.status = 'confirmed' and x.starts_at < $3 and $4 < x.ends_at) as taken
           from products p where p.tenant_id = $1 and p.id = $2`,
          [tenantId, b.product_id, b.ends_at, b.starts_at, b.resource_id]);
        if (capRow.rows[0].taken >= capRow.rows[0].cap)
          return { error: 409, message: 'اكتملت سعة الخانة' };
      }
      const r = await c.query(
        `update bookings set status = $3, confirmed_at = case when $3 = 'confirmed' then now() else confirmed_at end
         where id = $1 and tenant_id = $2 and status = $4 returning id, status`,
        [bookingId, tenantId, to, from]);
      if (!r.rowCount) return { error: 409, message: 'الحالة الحالية لا تسمح بهذا الإجراء' };
      return { booking: r.rows[0] };
    });
  }

  async listBookings(user, tenantId, { upcoming = true } = {}) {
    const a = await this.access(user, tenantId, 'bookings');
    if (a.error) return a;
    return withCtx(this.app, this.tc(user, tenantId), async (c) => {
      // نقرأ 201 لنفصح عن التقصيص بدل ادعاء اكتمال القائمة (نمط التعليقات)
      const r = await c.query(
        `select b.id, b.product_id as "productId", b.customer_name as "customerName", b.phone, b.starts_at as "startsAt", b.ends_at as "endsAt",
                b.status, b.cancel_reason as "cancelReason", b.created_at as "createdAt",
                p.title as "serviceTitle", p.duration_minutes as "durationMinutes",
                sr.name as "resourceName"
         from bookings b join products p on p.id = b.product_id and p.tenant_id = b.tenant_id
         left join service_resources sr on sr.id = b.resource_id and sr.tenant_id = b.tenant_id
         where b.tenant_id = $1 ${upcoming ? "and b.ends_at > now() - interval '1 day'" : ''}
         order by b.starts_at limit 201`, [tenantId]);
      return { bookings: r.rows.slice(0, 200), truncated: r.rows.length > 200, simulated: true };
    });
  }
}
