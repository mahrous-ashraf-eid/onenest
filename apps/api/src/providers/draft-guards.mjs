// Local checks reduce common unsafe claims; they are not a proof of truth or privacy.
const digits=s=>s.replace(/[٠-٩]/g,c=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[۰-۹]/g,c=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)));
const contact=/(?:https?:\/\/|www\.|mailto:|tel:|wa\.me\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[a-z0-9-]+\.)+(?:com|net|org|io|eg|shop|store|[a-z]{2,24})\b|\+?\d[\d\s().-]{6,}\d)/i;
const handle=/@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/u;
const policy=/(?:خصم|تخفيض|ضمان|مضمون|هدية|مجاني|مجاناً|مجانا|استرجاع|استبدال|discount|warrant|guarantee|free\s+shipping|\d\s*%)/i;
// الدفع عند الاستلام سياسة مشروطة: تُحجب إلا إذا كانت ضمن طرق الدفع المُتحققة الممررة
const codPolicy=/(?:الدفع\s*عند\s*الاستلام|كاش\s*عند|cash\s+on\s+delivery|\bCOD\b)/i;
const clean=v=>digits(v).normalize('NFKC').replace(/[\p{Cf}\u00ad]/gu,'');
// A narrow phrase lint, not a semantic claim detector. No passing draft proves
// execution. Match complete tokens, never past-tense fragments inside Egyptian
// offers/future verbs. Only immediately prefixed matched phrases are exempted.
const completedExecution = /(?<![\p{L}\p{N}_])(?:و?(?:اتبعت(?:لك|لها|له)?|بعت(?:لك|نا|ها|ه|ت)?|أرسلت|ارسلنا|أرسلنا|تم\s+(?:الإرسال|الارسال|إرسال|ارسال|الدفع|السداد|التحويل|تحصيل|خصم|إنشاء\s+(?:الطلب|الأوردر|الاوردر)|تسجيل\s+(?:الطلب|الأوردر|الاوردر))))(?![\p{L}\p{N}_])|\b(?:I|we|we've|I've)\s+(?:have\s+)?(?:sent|messaged|charged|debited|ordered|placed|created|received\s+(?:your\s+)?payment)\b|\b(?:message|DM|order|payment)\s+(?:(?:has|have)\s+been\s+|was\s+|is\s+)?(?:sent|placed|created|received|paid|charged)\b/giu;
// Exempt only an individual matched phrase with an immediate question/negation
// prefix. Never discard the rest of a clause: another assertion may follow it.
const immediateNonassertive = /(?:^|[^\p{L}\p{N}_])(?:هل|هو|ما|لم|لن)\s*$/iu;
export function executionClaimCheck(text) {
  if(typeof text!=='string')return null;
  const normalized=clean(text);
  completedExecution.lastIndex=0;
  for(const match of normalized.matchAll(completedExecution)){
    if(immediateNonassertive.test(normalized.slice(0,match.index)))continue;
    return 'draft_unverified_execution';
  }
  return null;
}
export function normalizeDigits(s){return digits(s);}
export function draftCheck(text,{prices=[],stocks=[],limit,paymentMethods=[]}){
 if(typeof text!=='string'||!text.trim()||text.length>Math.min(Number.isFinite(limit)?limit:4000,4000))return 'draft_length'; // hard cap: the guard regexes are quadratic on very long dotted/dashed input
 const normalized=clean(text);
 if(executionClaimCheck(text))return 'draft_unverified_execution';
 if(contact.test(normalized)||handle.test(normalized))return 'draft_external_contact';
 // The current contract supplies no promotions, warranty, return, shipping or COD policy.
 if(policy.test(normalized))return 'draft_unverified_policy';
 if(codPolicy.test(normalized)&&!paymentMethods.includes('cod'))return 'draft_unverified_policy';
 const amounts=[...normalized.matchAll(/(\d+(?:[.,]\d{1,2})?)\s*(?:جنيه|ج\.?\s*م\b|EGP\b)/gi)].map(x=>Number(x[1].replace(',','.')));
 if(amounts.some(n=>!prices.some(p=>Math.abs(p-n)<0.005)))return 'draft_unverified_price';
 const positive=/(?:متوفر|متاح|available|in\s+stock)/i.test(normalized);
 const negative=/(?:نفد|غير\s*(?:متوفر|متاح)|out\s+of\s+stock)/i.test(normalized);
 if((positive||negative)&&!stocks.length)return 'draft_unverified_stock';
 if(positive&&!negative&&stocks.some(s=>s<=0))return 'draft_unverified_stock';
 if(negative&&stocks.every(s=>s>0))return 'draft_unverified_stock';
 return null;
}
export function minimizeMessage(message){
 let s=clean(typeof message==='string'?message.slice(0,4000):message); // cap: regexes below are quadratic on huge input
 s=s.replace(/[^\r\n]*(?:عنواني|العنوان|شارع|شقة|عمارة|رقم\s*بطاقة|\baddress\b|\bstreet\b|\bnational\s*id\b)[^\r\n]*/gi,'[تم حجب بيانات عنوان أو هوية]');
 s=s.replace(/(?:https?:\/\/|www\.)[^\s]+/gi,'[رابط محجوب]');
 s=s.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[بريد محجوب]');
 s=s.replace(new RegExp(handle.source,'gu'),'[حساب محجوب]');
 s=s.replace(/\+?\d[\d\s().-]{6,}\d/g,'[رقم محجوب]');
 s=s.replace(/(?:اسمي|my name is)\s+[^\n،,.!?؟]{1,70}/gi,'[اسم محجوب]');
 return s;
}
