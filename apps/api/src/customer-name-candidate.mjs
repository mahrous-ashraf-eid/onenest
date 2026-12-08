// Narrow deterministic candidate extraction, never identity verification.
// Require an explicit name label and a bounded segment, not arbitrary first-person text.
export function customerNameCandidate(body){
 if(typeof body!=='string')return{status:'absent'};
 // Generic name mentions are not customer corrections. Require colon-labeled
 // fields; explicit self-name labels remain supported in combined inquiries.
 const label=/(?:^|[\s،,;؛.!؟?])(?:و?(?:اسمي|إسمي|أسمى|اسمى)(?:\s*[:：]\s*|\s+)|(?:الإسم|الاسم)(?:\s+الكامل)?\s*[:：]\s*)/gu;
 const matches=[...body.matchAll(label)];if(!matches.length)return{status:'absent'};
 // Questions/references are neither replacements nor erasures of earlier names.
 const start=matches[0].index,end=start+matches[0][0].length;
 const clauseStart=Math.max(...['\n','\r','،',',',';','؛','.','!','؟','?'].map(c=>body.lastIndexOf(c,start-1)))+1;
 const prefix=body.slice(clauseStart,start);
 const suffix=body.slice(end).split(/[\n\r،,;؛.!؟?]/u)[0];
 if(/(?:^|\s)(?:ايه|إيه|ماهو|ما|هل|اسم\s+المنتج|الفاتورة)(?:\s|$)/u.test(prefix+' '+suffix))return{status:'absent'};
 // A question mark immediately ending the name clause is ambiguous, while a
 // separate delivery question must not suppress an explicit name field.
 const after=body.slice(end+suffix.length);if(/^[؟?]/u.test(after))return{status:'ambiguous'};
 if(matches.length!==1)return{status:'ambiguous'};
 const rest=body.slice(matches[0].index+matches[0][0].length);
 // Boundaries are punctuation/newline or labeled fields, not every word starting waw.
 const segment=rest.split(/[\n\r،,;؛.!؟?]|\s+(?:و?الدفع|و?رقمي|و?تليفوني|و?موبايلي|و?الهاتف|و?العنوان|و?عنواني|و?عنوان|و?شارع|و?محافظة|و?التوصيل)(?=\s|[:：]|$)/u)[0].trim();
 const tokens=segment.split(/\s+/u);
 if(tokens.length<1||tokens.length>5||segment.length>100||!tokens.every(t=>/^[\p{L}\p{M}]+(?:[-'][\p{L}\p{M}]+)?$/u.test(t)))return{status:'ambiguous'};
 // Common propositions should not be promoted to a shipping identity.
 if(tokens.some(t=>/^(?:عايز|عاوز|مش|لا|محتاج|هو|هي|أنا|انا|تمام|الطلب|دفعت|شارع|رقم|العميل|معروف|بالمناسبة|بتاع|المنتج|الفاتورة|ده|الكامل|الأستاذ|بيه|وعايز|وعاوز)$/u.test(t)))return{status:'ambiguous'};
 return{status:'candidate',value:tokens.join(' ')};
}
