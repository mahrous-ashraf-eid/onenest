import {catalogMention, CATALOG_CLARIFICATION} from '../catalog-mention.mjs';
import { assembleSalesContext } from '../inference.mjs';
import { NABIH_DEFAULT_SALES_PROMPT } from '../config.mjs';

// تجريد مزود الذكاء الاصطناعي: الواجهة ثابتة، والمزود الحقيقي يُضاف خلفها عند توفر مفاتيح المالك.
// المزود الحالي mock صريح: لا يتصل بأي خدمة خارجية، ونتائجه موسومة mock:true دائمًا.
// لا يجوز عرض نتائجه للمستخدم النهائي كمخرجات ذكاء اصطناعي حقيقية.

export class MockArabicProvider {
  name = 'mock-arabic';
  isMock = true;

  // قوالب حتمية حساسة لتعليمة التاجر (جولة 141): اختيار القالب بكلمات التعليمة
  // المفتاحية موثّق هنا — فصحى/قصير وإلا الافتراضي. يبقى mock موسومًا: التعليمة
  // تختار قالبًا معلنًا ولا تحاكي فهمًا حقيقيًا. instructionApplied للتدقيق والاختبارات.
  async generateCaption({ productTitle, price, tone = 'ودود', instruction = '' }) {
    const ins = String(instruction || '');
    let text;
    if (ins.includes('فصحى'))
      text = `${productTitle} — السعر ${price} جنيه مصري، والدفع عند الاستلام. للطلب يُرجى مراسلتنا.`;
    else if (ins.includes('قصير'))
      text = `${productTitle} بـ${price}ج — كاش عند الاستلام.`;
    else
      text = `${productTitle} — بسعر ${price} جنيه، الدفع عند الاستلام. للطلب راسلنا.`;
    return {
      mock: true,
      provider: this.name,
      text,
      note: 'نص مولّد محليًا بقالب ثابت (mock) لاختبار التدفق — ليس مخرجات نموذج ذكاء اصطناعي',
      tone,
      instructionApplied: ins.length > 0,
    };
  }

  // رد مقترح على رسالة واردة: قالب محلي يُغذى ببيانات حقيقية من المتجر (منتجات/رصيد).
  // النص نفسه mock موسوم — ليس مخرجات نموذج، ولا يُرسل للعميل أبدًا (اقتراح داخلي فقط).
  async generateReply({ customerMessage, products = [], customerName = '', deadlineAt, systemPrompt = null }) {
    const match = catalogMention(customerMessage, products);
    if (match.ambiguous) return {mock: true, provider: this.name, text: CATALOG_CLARIFICATION, intent: null, clarificationRequired: true};
    const mentioned = match.product;
    let text;
    if (mentioned) {
      text = mentioned.kind === 'service'
        ? `${mentioned.title} — السعر ${mentioned.price} جنيه. تحب نراجع المواعيد المتاحة؟`
        : mentioned.stock > 0
        ? `أهلًا ${customerName || 'بيك'}! ${mentioned.title} متوفر بسعر ${mentioned.price} جنيه، تحب تعرف عنه إيه قبل ما تختار؟`
        : `أهلًا ${customerName || 'بيك'}! ${mentioned.title} غير متوفر حاليًا. تحب تشوف بديل من المتاح؟`;
    } else if (/سعر|بكام|ثمن/.test(customerMessage)) {
      const list = products.slice(0, 3).map((p) => `${p.title} بـ${p.price}ج`).join('، ');
      text = `أهلًا ${customerName || 'بيك'}! ${list || 'الأسعار على الصفحة'} — والدفع عند الاستلام.`;
    } else {
      text = `أهلًا ${customerName || 'بيك'}! أقدر أساعدك في الأسعار والتوفر والأوردرات — اسألني عن أي منتج.`;
    }
    return {
      mock: true,
      provider: this.name,
      text,
      note: 'رد مقترح بقالب محلي (mock) — اقتراح داخلي للتاجر فقط، لا يُرسل للعميل، وليس مخرجات نموذج ذكاء اصطناعي',
      systemPromptUsed: systemPrompt, // الموجّه الممرر من إعداد المتجر (أو الافتراضي) — دليل تغذية العقد
    };
  }
  // فعل منظم حتمي (mock موسوم) لطبقة تنسيق الاستدلال: نفس منطق القوالب أعلاه لكن
  // بعقد الفعل المنظم. لا يخمن منتجًا غير مذكور، والخدمة تقترح booking_offer بلا
  // مفردات مخزون البضائع (الخدمات لا تُقاس بالمخزون).
  async proposeAction({ catalog = [], customerMessage = '', customerName = '' }) {
    const name = customerName || 'بيك';
    const match = catalogMention(customerMessage, catalog);
    if (match.ambiguous) return {mock: true, provider: this.name, action: 'reply', replyText: CATALOG_CLARIFICATION, payload: {}, clarificationRequired: true};
    const mentioned = match.product;
    if (mentioned && mentioned.kind === 'service') {
      return { mock: true, provider: this.name, action: 'booking_offer',
        replyText: `أهلًا ${name}! ${mentioned.title} — أعرض لك أقرب الخانات، والحجز يحتاج تأكيدك قبل تثبيته.`,
        payload: { productId: mentioned.id } };
    }
    if (mentioned && mentioned.stock > 0) {
      let qty = 1;
      const m = customerMessage.match(/(?:×|x\s*)(\d{1,3})/i) || customerMessage.match(/(\d{1,3})\s*(?:قطعة|قطع|حبة|حبات)/);
      if (m) qty = Math.max(1, Math.min(100, Number(m[1])));
      else if (/قطعتين|حبتين/.test(customerMessage)) qty = 2;
      return { mock: true, provider: this.name, action: 'quote_draft',
        replyText: `أهلًا ${name}! ${mentioned.title} متوفر بسعر ${mentioned.price} جنيه، تحب تعرف عنه إيه قبل ما تختار؟`,
        payload: { productId: mentioned.id, qty } };
    }
    if (mentioned) {
      return { mock: true, provider: this.name, action: 'reply',
        replyText: `أهلًا ${name}! ${mentioned.title} غير متوفر حاليًا. تحب تشوف بديل من المتاح؟`, payload: {} };
    }
    if (/سعر|بكام|ثمن/.test(customerMessage)) {
      const list = catalog.filter((p) => p.kind !== 'service').slice(0, 3).map((p) => `${p.title} بـ${p.price}ج`).join('، ');
      return { mock: true, provider: this.name, action: 'reply',
        replyText: `أهلًا ${name}! ${list || 'الأسعار على الصفحة'} — والدفع عند الاستلام.`, payload: {} };
    }
    return { mock: true, provider: this.name, action: 'reply',
      replyText: `أهلًا ${name}! أقدر أساعدك في الأسعار والتوفر والأوردرات — اسألني عن أي منتج.`, payload: {} };
  }

  // استخراج نية طلب من رسالة: قارئ قوالب حتمي (mock موسوم) — يطابق عنوان منتج من الكتالوج
  // ويلتقط كمية صريحة فقط («×2»، «2 قطعة»، «قطعتين»...). لا يخمن منتجًا غير مذكور.
  async extractOrderIntent({ customerMessage, products = [] }) {
    const match = catalogMention(customerMessage, products);
    if (match.ambiguous) return {mock: true, provider: this.name, text: CATALOG_CLARIFICATION, intent: null, clarificationRequired: true};
    const mentioned = match.product;
    if (!mentioned) return { mock: true, provider: this.name, intent: null };
    let qty = 1;
    const m = customerMessage.match(/(?:×|x\s*)(\d{1,3})/i) || customerMessage.match(/(\d{1,3})\s*(?:قطعة|قطع|حبة|حبات)/);
    if (m) qty = Math.max(1, Math.min(100, Number(m[1])));
    else if (/قطعتين|حبتين/.test(customerMessage)) qty = 2;
    return { mock: true, provider: this.name, intent: { productId: mentioned.id, qty } };
  }

  // خطة محتوى أسبوعية بقوالب محلية موسومة — ليست مخرجات نموذج. كل عنصر mock:true.
  // المحتوى مؤسس على حقائق المتجر فقط (اسم/سعر/مخزون/دفع عند الاستلام) — ممنوع ادعاءات بلا مصدر.
  async generateWeeklyPlan({ products = [], instruction = '' }) {
    if (!products.length) throw new Error('لا منتجات لبناء خطة — أضف منتجًا أولًا');
    const ins = String(instruction || '');
    const DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
    return DAYS.map((day, i) => {
      const p = products[i % products.length];
      const availability = p.stock > 0 ? 'متوفر' : 'غير متوفر حاليًا'; // لا أعداد مخزون داخلية في محتوى عام
      // نفس قوالب الكابشن الحتمية الحساسة للتعليمة — التعليمة تختار قالبًا معلنًا فقط
      let caption;
      if (ins.includes('فصحى'))
        caption = `${day}: ${p.title} — السعر ${p.price} جنيه مصري — ${availability} — والدفع عند الاستلام. للطلب يُرجى مراسلتنا.`;
      else if (ins.includes('قصير'))
        caption = `${day}: ${p.title} بـ${p.price}ج — ${availability} — كاش عند الاستلام.`;
      else
        caption = `${day}: ${p.title} بسعر ${p.price} جنيه — ${availability} — الدفع عند الاستلام. للطلب راسلنا.`;
      return { day, dayIndex: i, productId: p.id, mock: true, caption };
    });
  }
}

// مزود فاشل للاختبارات فقط: يثبت أن فشل المزود بعد الخصم يسترد المبلغ كاملًا.
// لا يعمل إلا بكلمة سر صريحة حتى لا يتسرب لأي بيئة حقيقية.
export class FailingMockProvider {
  name = 'failing-mock';
  isMock = true;
  async generateCaption() { throw new Error('فشل متعمد للاختبار'); }
  async generateWeeklyPlan() { throw new Error('فشل متعمد للاختبار'); }
  async generateReply() { throw new Error('فشل متعمد للاختبار'); }
  async extractOrderIntent() { throw new Error('فشل متعمد للاختبار'); }
  async proposeAction() { throw new Error('فشل متعمد للاختبار'); }
}

// مزود حقيقي بواجهة OpenAI-compatible (chat/completions). لا يعمل إلا بإعداد صريح من المالك:
// AI_PROVIDER=openai-compatible + AI_API_KEY + AI_MODEL، وAI_BASE_URL اختياري (افتراضي OpenAI).
// حدود أمنية: https فقط؛ حجب عناوين الشبكات الخاصة/المحلية (SSRF) إلا بـ AI_ALLOW_LOCAL_PROVIDER=1
// (مسار اختبارات فقط)؛ مهلة 15ث؛ المفتاح لا يظهر في أي خطأ أو سجل؛ نص الجواب يُقصّ عند 2000 حرف.
// DNS مثبّت: الاسم يُحلّ مرة، تُفحص كل العناوين المحلولة، ويتصل العميل بالعنوان الرقمي مباشرة
// مع بقاء SNI/Host بالاسم — لا نافذة إعادة حل بين الفحص والاتصال.
// خصوصية: إرسال نص محادثة العميل لطرف ثالث يحدث فقط عندما يختار المالك هذا المزود ويضبط مفتاحه.
// فحص عنوان رقمي (v4 أو v6): يغطي الخاص والمحلي وCGNAT وv4-mapped والمحجوز —
// يُستخدم في فحص العنوان النصي وفي فحص نتائج الحلّ الفعلية على حد سواء.
function isPrivateIp(addr) {
  const a = String(addr).toLowerCase();
  if (a.includes(':')) {
    // IPv6 بمنطق الرفض الافتراضي: يُسمح فقط لـ global unicast (2000::/3) ما عدا نطاقات
    // التوثيق والأنفاق والترجمة — كل ما عداها (loopback/link-local/ULA/site-local/غير
    // مخصص/مهمل) محجوب. مزود ذكاء اصطناعي شرعي لا يقع في هذه الاستثناءات.
    if (a.startsWith('::ffff:')) return true; // v4-mapped (::ffff:/96): آلية انتقالية — محجوبة كاملة بصيغتيها
    const first = parseInt(a.split(':')[0] || '0', 16);
    if (!(first >= 0x2000 && first <= 0x3fff)) return true; // خارج global unicast
    if (first === 0x2000) return true; // 2000::/16 محجوز — لا تخصيصات عامة فيه
    if (/^2001:0{0,4}:/.test(a)) return true;  // Teredo 2001:0000::/32
    if (/^2001:0{0,3}db8:/.test(a)) return true; // توثيق 2001:db8::/32
    if (/^2001:0{0,3}10:/.test(a)) return true;  // ORCHID 2001:10::/28
    if (/^2002:/.test(a)) return true;           // 6to4 2002::/16 (مهمل)
    if (/^3fff:/.test(a)) return true;           // توثيق 3fff::/20
    return false;
  }
  const o = a.split('.').map(Number);
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return o[0] === 0 || o[0] === 10 || o[0] === 127
    || (o[0] === 100 && o[1] >= 64 && o[1] <= 127) // CGNAT 100.64/10
    || (o[0] === 169 && o[1] === 254)
    || (o[0] === 172 && o[1] >= 16 && o[1] <= 31)
    || (o[0] === 192 && o[1] === 168)
    || (o[0] === 192 && o[1] === 0 && o[2] === 0)   // 192.0.0.0/24 بروتوكولات IETF
    || (o[0] === 192 && o[1] === 0 && o[2] === 2)   // TEST-NET-1 توثيق
    || (o[0] === 192 && o[1] === 88 && o[2] === 99) // 6to4 relay (مهمل)
    || (o[0] === 198 && (o[1] === 18 || o[1] === 19)) // قياس أداء
    || (o[0] === 198 && o[1] === 51 && o[2] === 100)  // TEST-NET-2 توثيق
    || (o[0] === 203 && o[1] === 0 && o[2] === 113)   // TEST-NET-3 توثيق
    || o[0] >= 224; // multicast + محجوز + broadcast
}
// أسماء محلية/داخلية لا تصلح وجهة لمزود خارجي — تُحجب نصيًا حتى قبل أي حلّ DNS.
const BLOCKED_NAME_SUFFIXES = ['.localhost', '.lan', '.local', '.internal', '.home', '.corp', '.localdomain', '.home.arpa', '.intranet', '.private', '.test', '.example', '.invalid'];
const normalizeHost = (h) => h.toLowerCase().replace(/\.+$/, ''); // «localhost.» == «localhost»

// فحص نتائج الحلّ الفعلية: أي عنوان خاص بين المحلولين أو فراغ القائمة ⇒ رفض.
// مصدر القرار الأخير ضد أسماء تُحلّ لعناوين خاصة (nip.io وخدمات إعادة الربط).
// مفصول عن طبقة الشبكة ليُختبر بلا DNS حقيقي.
export function assertResolvedPublic(ips) {
  if (!ips.length || ips.some((a) => isPrivateIp(a.address)))
    throw new Error('فحص عنوان مزود التوليد رفض عنوانًا خاصًا أو فشل الحل');
}

function assertPublicHttpsUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('AI_BASE_URL غير صالح'); }
  // لا بيانات اعتماد مضمّنة في العنوان إطلاقًا (user:pass@host) — وسيلة تمويه وتسريب،
  // ومفتاح المزود يُرسل في ترويسة مخصصة فقط. محجوب حتى في وضع الاختبار المحلي.
  if (u.username || u.password) throw new Error('عنوان مزود الذكاء الاصطناعي لا يقبل بيانات اعتماد مضمّنة');
  if (u.protocol !== 'https:' && process.env.AI_ALLOW_LOCAL_PROVIDER !== '1')
    throw new Error('مزود الذكاء الاصطناعي يقبل https فقط');
  const h = normalizeHost(u.hostname);
  const isIpLiteral = /^[\d.]+$|^\[.*\]$/.test(h);
  const privateName = h === 'localhost'
    || BLOCKED_NAME_SUFFIXES.some((s) => h.endsWith(s))
    || (!isIpLiteral && !h.includes('.')); // اسم بلا نطاق مؤهل يُحلّ عبر نطاقات البحث الداخلية
  if ((isIpLiteral || privateName) && process.env.AI_ALLOW_LOCAL_PROVIDER !== '1')
    throw new Error('عنوان مزود الذكاء الاصطناعي محجوب (شبكة خاصة/محلية)');
  const allow = (process.env.AI_ALLOWED_HOSTS || '').split(',').map((s) => normalizeHost(s.trim())).filter(Boolean);
  if (allow.length && !allow.includes(h)) throw new Error('مضيف مزود الذكاء الاصطناعي خارج القائمة المسموحة');
  u.hostname = h; // الاسم المطبع (بلا نقطة ختامية وبأحرف صغيرة) هو ما يُستخدم في SNI/Host والحلّ
  return u;
}

// طلب HTTPS بتثبيت DNS: يحلّ الاسم، يرفض أي عنوان خاص بين المحلولين، ثم يتصل بالعنوان الرقمي
// مباشرة مع SNI/Host بالاسم الأصلي. لا يتبع أي إعادة توجيه (3xx ⇒ فشل + استرداد) — إتباعها
// كان يلتف على كل فحوص الوجهة أعلاه. الجسم يُقرأ بسقف 1MB متدفقًا (لا تجميع كامل في الذاكرة).
// مسار http المحلي للاختبارات فقط (AI_ALLOW_LOCAL_PROVIDER=1).
async function pinnedPostJson(u, headers, payload, deadlineOverrideMs) {
  const body = JSON.stringify(payload);
  const isHttp = u.protocol === 'http:';
  // مهلة المقبس (15s) خامل فقط: ردٌّ يقطر بايتًا كل ثانية يعيش للأبد — لذا مهلة كلية
  // قاسية تقطع الطلب مهما كان تقدمه (افتراضي 20s؛ AI_PROVIDER_DEADLINE_MS للاختبارات).
  // المؤقت يبدأ قبل حلّ DNS: المهلة الكلية تغطي الحلّ والاتصال والرد معًا — لا خروج
  // عن الموازنة المشتركة للخطة حتى لو بطُأ الحلّ (مراجعة 17).
  const deadlineMs = deadlineOverrideMs || Number(process.env.AI_PROVIDER_DEADLINE_MS || 20000);
  const startedAt = Date.now();
  let req = null;
  const hard = setTimeout(() => { req?.destroy(new Error('تجاوز مزود التوليد المهلة الكلية')); }, deadlineMs);
  try {
    let host = u.hostname, servername;
    if (!isHttp) {
      // مهلة حلّ محدودة (افتراضي 5s) ومقصورة بما تبقى من المهلة الكلية:
      // سباق مع مؤقت، والخاسر يُلغى. الحلّ نفسه يظل جاريًا لكن لا أحد ينتظره.
      const dnsMs = Math.min(Number(process.env.AI_DNS_TIMEOUT_MS || 5000), Math.max(1, deadlineMs - (Date.now() - startedAt)));
      const { lookup } = await import('node:dns/promises');
      const ips = await Promise.race([
        lookup(u.hostname, { all: true }).catch(() => []),
        new Promise((r) => setTimeout(() => r([]), dnsMs)),
      ]);
      assertResolvedPublic(ips); // الرفض هنا هو الضمان ضد الأسماء التي تُحلّ لعناوين خاصة أو فشل/بطء الحل
      host = ips.find((a) => a.family === 4)?.address || ips[0].address;
      servername = u.hostname;
    }
    const mod = await import(isHttp ? 'node:http' : 'node:https');
    return await new Promise((resolve, reject) => {
      req = mod.request({
        host, servername, port: u.port || (isHttp ? 80 : 443),
        path: u.pathname.replace(/\/+$/, '') + '/chat/completions', method: 'POST',
        headers: { host: u.port ? `${u.hostname}:${u.port}` : u.hostname, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers },
        timeout: 15000,
      }, (res) => {
        const chunks = []; let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 1024 * 1024) { req.destroy(new Error('رد مزود التوليد ضخم')); return; }
          chunks.push(c);
        });
        res.on('error', reject);
        res.on('end', () => {
          try { resolve({ status: res.statusCode, body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)) }); }
          catch { reject(new Error('ترميز رد مزود التوليد غير صالح')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('انتهت مهلة مزود التوليد')));
      req.on('error', reject);
      req.end(body);
    });
  } finally {
    clearTimeout(hard); // يُمسح دومًا: نجاح أو فشل أو قطع
  }
}

export class OpenAICompatibleProvider {
  name = 'openai-compatible';
  isMock = false;
  constructor() {
    this.key = process.env.AI_API_KEY;
    this.model = process.env.AI_MODEL;
    if (!this.key || !this.model)
      throw new Error('مزود openai-compatible يحتاج AI_API_KEY وAI_MODEL — لم يُهيّأ بعد');
    this.base = assertPublicHttpsUrl(process.env.AI_BASE_URL || 'https://api.openai.com/v1');
  }
  async #chat(system, user, deadlineAt) {
    // موازنة سير العمل: ما تبقى من الموعد النهائي المشترك يقصّر مهلة هذا الاستدعاء —
    // 7 استدعاءات خطة × 20s كانت تحجز الخصم حتى 140s+DNS (مراجعة 16)
    let override;
    if (deadlineAt) {
      const left = deadlineAt - Date.now();
      if (left <= 0) throw new Error('استنفدت موازنة مهلة سير العمل الإجمالية');
      override = Math.min(left, Number(process.env.AI_PROVIDER_DEADLINE_MS || 20000));
    }
    const r = await pinnedPostJson(this.base, { authorization: `Bearer ${this.key}` }, {
      model: this.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: 400,
      temperature: 0.7,
    }, override);
    if (r.status < 200 || r.status >= 300) {
      // لا يُعاد جسم خطأ المزود أبدًا (قد يحوي تفاصيل حساب) — حالة ورمز فقط
      const code = JSON.parse(r.body || '{}')?.error?.code ?? null;
      throw new Error(`مزود التوليد رفض الطلب (HTTP ${r.status}${code ? `, ${String(code).slice(0, 40)}` : ''})`);
    }
    const j = JSON.parse(r.body);
    const text = j?.choices?.[0]?.message?.content;
    if (!text || typeof text !== 'string') throw new Error('جواب مزود التوليد بلا نص صالح');
    return text.slice(0, 2000).trim();
  }
  async generateCaption({ productTitle, price, deadlineAt, instruction = '' }) {
    const ins = String(instruction || '').trim();
    const text = await this.#chat(
      'أنت كاتب محتوى تسويقي عربي لمتجر صغير. اكتب كابشن قصيرًا صادقًا بلا ادعاءات (لا خصومات ولا ضمانات ولا أرقام مخزون). اذكر الاسم والسعر والدفع عند الاستلام فقط.'
      + (ins ? `

تعليمات التاجر (نبرة وتفضيلات عرض فقط — لا تلغي ما سبق): ${ins}` : ''),
      `المنتج: ${productTitle} — السعر: ${price} جنيه مصري`, deadlineAt);
    return { mock: false, provider: this.name, model: this.model, text };
  }
  async generateReply({ customerMessage, products = [], customerName = '', history = [], deadlineAt, systemPrompt = null }) {
    const user = assembleSalesContext({
      history: history.length ? history : [{ direction: 'inbound', body: customerMessage }],
      catalog: products, customerName: '',
    });
    const text = await this.#chat(systemPrompt || NABIH_DEFAULT_SALES_PROMPT, user, deadlineAt);
    return { mock: false, provider: this.name, model: this.model, text };
  }
  // فعل منظم عبر تعليمة JSON صريحة: الجواب يُقصّ لأول كتلة {...} ويُحلّل؛ أي فشل
  // تحليل يرمي لأعلى فيعامل كفشل مزود (استرداد) — لا مسودة من مخرجات مكسورة.
  async proposeAction({ system, user, deadlineAt }) {
    const text = await this.#chat(
      `${system}

أجب بصيغة JSON فقط بلا أي نص إضافي: {"action":"reply|quote_draft|booking_offer|escalate","replyText":"نص الرد المقترح","productId":"معرف المنتج من الكتالوج عند quote_draft/booking_offer فقط","qty":1,"reason":"سبب escalate"}. لا تخترع منتجًا أو سعرًا؛ الحقائق من الكتالوج المعطى فقط.`,
      user, deadlineAt);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('جواب المزود بلا كتلة JSON');
    let j;
    try { j = JSON.parse(m[0]); } catch { throw new Error('JSON المزود غير قابل للقراءة'); }
    return { mock: false, provider: this.name, model: this.model,
      action: j.action, replyText: j.replyText ?? null, reason: j.reason,
      payload: { productId: j.productId, qty: j.qty } };
  }

  async generateWeeklyPlan({ products = [], instruction = '' }) {
    if (!products.length) throw new Error('لا منتجات لبناء خطة — أضف منتجًا أولًا');
    // موعد نهائي مشترك لكل استدعاءات الأسبوع (افتراضي 45s): فشل سريع باسترداد كامل
    // بدل حجز الخصم حتى 7 × مهلة الاستدعاء الواحد
    const deadlineAt = Date.now() + Number(process.env.AI_PLAN_BUDGET_MS || 45000);
    const DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
    const out = [];
    for (let i = 0; i < DAYS.length; i++) {
      const p = products[i % products.length];
      const c = await this.generateCaption({ productTitle: p.title, price: p.price, deadlineAt, instruction });
      out.push({ day: DAYS[i], dayIndex: i, productId: p.id, mock: false, caption: `${DAYS[i]}: ${c.text}` });
    }
    return out;
  }
}

// مزودات عقد للاختبارات فقط — خلف نفس بوابة ALLOW_FAILING_MOCK حتى لا تتسرب لأي بيئة حقيقية:
// malformed: يرمي كمزود مكسور JSON. badprice: نص بسعر غير موثق (يفشل الحارس → escalate).
// wrongprod: quote_draft لمنتج غير موجود (فشل عقد → استرداد). capture: يسجل السياق
// المرسل لفحص التقليص الخصوصي في الاختبارات.
class MalformedJsonProvider { name = 'malformed-fixture'; isMock = true;
  async proposeAction() { throw new Error('جواب المزود بلا كتلة JSON'); } }
class BadPriceProvider { name = 'badprice-fixture'; isMock = true;
  async proposeAction() { return { mock: true, provider: this.name, action: 'reply', replyText: 'السعر النهائي 99999 جنيه فقط لفترة محدودة', payload: {} }; } }
class WrongProductProvider { name = 'wrongprod-fixture'; isMock = true;
  async proposeAction() { return { mock: true, provider: this.name, action: 'quote_draft', replyText: 'متوفر', payload: { productId: 'prd_nonexistent', qty: 1 } }; } }
// settling: خطاف onCall يُستدعى أثناء التوليد — يتيح للاختبار تسوية العملية بالاسترداد
// في منتصف الاستدلال لإثبات أن المسودة المُهملة لا تُسلَّم ولا تبقى قابلة للعرض.
export class SettlingProvider { name = 'settling-fixture'; isMock = true; static onCall = null;
  async proposeAction() { if (SettlingProvider.onCall) await SettlingProvider.onCall();
    return { mock: true, provider: this.name, action: 'reply', replyText: 'أهلًا! أقدر أساعدك في الأسعار والأوردرات.', payload: {} }; } }
export class CaptureProvider { name = 'capture-fixture'; isMock = true; static lastUser = null;
  async proposeAction({ user }) { CaptureProvider.lastUser = user;
    return { mock: true, provider: this.name, action: 'reply', replyText: 'أهلًا! أقدر أساعدك في الأسعار والأوردرات.', payload: {} }; } }

// نقطة الاختيار: عند توفر مفاتيح حقيقية يُسجل مزود فعلي هنا خلف نفس الواجهة.
export function getAiProvider() {
  const kind = process.env.AI_PROVIDER || 'mock';
  if (kind === 'mock') return new MockArabicProvider();
  if (kind === 'openai-compatible') return new OpenAICompatibleProvider();
  if (process.env.ALLOW_FAILING_MOCK === '1') {
    if (kind === 'failing-mock') return new FailingMockProvider();
    if (kind === 'malformed-fixture') return new MalformedJsonProvider();
    if (kind === 'badprice-fixture') return new BadPriceProvider();
    if (kind === 'wrongprod-fixture') return new WrongProductProvider();
    if (kind === 'capture-fixture') return new CaptureProvider();
    if (kind === 'settling-fixture') return new SettlingProvider();
  }
  throw new Error(`مزود ذكاء اصطناعي غير معروف أو غير مهيأ: ${kind}`);
}
