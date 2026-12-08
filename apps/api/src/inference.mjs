import {catalogMention, CATALOG_CLARIFICATION} from './catalog-mention.mjs';
// تنسيق الاستدلال (P1): طبقة فوق واجهة المزود تحوّل رد المزود إلى فعل منظم مُتحقق.
// لا ترسل شيئًا ولا تخصم مخزونًا ولا تنشئ أوردرًا أو حجزًا: مخرجاتها مسودة داخلية
// للتاجر فقط. أي فشل عقد أو حارس يتحول إلى escalate بلا نص — لا محتوى غير مُتحقق
// يظهر كاقتراح. الافتراضي يبقى mock موسومًا حتى مفاتيح المالك.
import { draftCheck, minimizeMessage } from './providers/draft-guards.mjs';
import { INPUT_LIMITS, PAYMENT_METHODS } from './config.mjs';

export const INFERENCE_ACTIONS = ['reply', 'quote_draft', 'booking_offer', 'escalate'];

// فشل عقد المزود: يُعامل كفشل مزود (استرداد الخصم) — لا مسودة من خرطوم مكسور
export class InferenceContractError extends Error {
  constructor(reason) { super(`عقد المزود: ${reason}`); this.reason = reason; }
}

// تجميع سياق المحادثة للمزود: الكتالوج بالتوفر المنطقي فقط (لا أعداد مخزون داخلية —
// متطلبة المالك 1)، ونصوص العميل الواردة تُقلَّم (هواتف/عناوين/روابط محجوبة) قبل
// أي مغادرة محتملة لمزود خارجي. نصوص المتجر الصادرة داخلية التحرير فتمر كما هي.
export function assembleSalesContext({ history, catalog, customerName }) {
  const cat = catalog.slice(0, 20)
    .map((p) => `${p.title}: ${p.price}ج، ${p.kind === 'service' ? 'خدمة بالحجز' : (p.stock > 0 ? 'متوفر' : 'غير متوفر')}`)
    .join('\n');
  const conv = history
    .map((m) => `${m.direction === 'inbound' ? 'العميل' : 'المتجر'}: ${m.direction === 'inbound' ? minimizeMessage(m.body) : m.body}`)
    .join('\n');
  return `الكتالوج:\n${cat || '(فارغ)'}\n\nالمحادثة الأخيرة:\n${conv || '(بداية المحادثة)'}\n\nالعميل: ${customerName || 'بدون اسم'}`;
}

// تحقق شكل مخرجات المزود فقط (بلا ربط بالكتالوج): يرمي InferenceContractError
export function validateProviderAction(raw) {
  if (!raw || typeof raw !== 'object') throw new InferenceContractError('not_object');
  const action = raw.action;
  if (!INFERENCE_ACTIONS.includes(action)) throw new InferenceContractError('unknown_action');
  if (action === 'escalate') {
    const reason = typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : 'provider_escalated';
    return { action, replyText: null, payload: {}, reason };
  }
  const replyText = typeof raw.replyText === 'string' ? raw.replyText.trim() : '';
  if (!replyText || replyText.length > INPUT_LIMITS.messageBody) throw new InferenceContractError('bad_reply_text');
  const payload = (raw.payload && typeof raw.payload === 'object') ? raw.payload : {};
  if (action === 'quote_draft') {
    if (typeof payload.productId !== 'string' || !payload.productId) throw new InferenceContractError('missing_product');
    const qty = payload.qty == null ? 1 : Number(payload.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) throw new InferenceContractError('bad_qty');
    return { action, replyText, payload: { productId: payload.productId, qty } };
  }
  if (action === 'booking_offer') {
    if (typeof payload.productId !== 'string' || !payload.productId) throw new InferenceContractError('missing_product');
    return { action, replyText, payload: { productId: payload.productId } };
  }
  return { action, replyText, payload: {} };
}

// الربط بالكتالوج + الحراسة: مرجعية الحقيقة هي صفوف القاعدة لا نص المزود.
// - quote_draft: المنتج موجود، بضاعة (ليس خدمة)، متوفر؛ السعر يُشتق من القاعدة.
// - booking_offer: المنتج موجود وخدمة. الخانات الفعلية تُحسب بمحرك الخانات الحتمي
//   عند التحقيق (جولة لاحقة) — الاستدلال يقترح فقط ولا يلتزم بخانة.
// - الحارس النصي يعمل على نطاق المنتجات المذكورة فقط (سعر/مخزون ذلك المنتج)،
//   ومخزون الخدمات خارج فحص المخزون (الخدمات لا تُقاس بالمخزون).
export function bindAndGuard(parsed, catalog) {
  if (parsed.action === 'escalate') return { ...parsed, guardResult: null };
  const payload = { ...parsed.payload };
  if (parsed.action === 'quote_draft' || parsed.action === 'booking_offer') {
    const prod = catalog.find((p) => p.id === payload.productId);
    if (!prod) throw new InferenceContractError('unknown_product');
    if (parsed.action === 'quote_draft') {
      if (prod.kind === 'service') throw new InferenceContractError('wrong_kind');
      if (!(prod.stock > 0)) throw new InferenceContractError('out_of_stock');
      payload.unitPrice = prod.price; // من القاعدة — سعر المزود في النص يفحصه الحارس
    } else if (prod.kind !== 'service') throw new InferenceContractError('wrong_kind');
  }
  const scope = catalog.filter((p) => p.id === payload.productId || (p.title && parsed.replyText.includes(p.title)));
  const guard = draftCheck(parsed.replyText, {
    prices: scope.map((p) => p.price),
    stocks: scope.filter((p) => p.kind !== 'service').map((p) => p.stock),
    limit: INPUT_LIMITS.messageBody,
    paymentMethods: PAYMENT_METHODS,
  });
  if (guard) return { action: 'escalate', replyText: null, payload: {}, reason: 'guard_rejected', guardResult: guard };
  return { action: parsed.action, replyText: parsed.replyText, payload, guardResult: null };
}

// النقطة الكاملة: مزود ← تحقق عقد ← ربط وحراسة. فشل المزود/العقد يرمي لأعلى (مسار الاسترداد).
export async function orchestrateSalesReply({ provider, systemPrompt, contextUser, catalog, customerMessage, customerName }) {
  if (catalogMention(customerMessage, catalog).ambiguous) return {action:'reply',replyText:CATALOG_CLARIFICATION,payload:{},guardResult:null,clarificationRequired:true};
  const raw = await provider.proposeAction({
    system: systemPrompt, user: contextUser, catalog, customerMessage, customerName,
  });
  return bindAndGuard(validateProviderAction(raw), catalog);
}
