// Pure deterministic templates, not provider output or verified product facts.
export const STUDIO_STAGES=['analysis','copy','ugc','creative'];
export function validateBrief(x){
 if(!x||typeof x!=='object'||Array.isArray(x))return null;
 const limits={title:160,description:2000,price:80,audience:500,offer:500,notes:1000};const out={};
 for(const[k,max]of Object.entries(limits)){if(typeof x[k]!=='string'||x[k].length>max||x[k].includes('\0'))return null;out[k]=x[k].trim();}
 if(!out.title||!out.description)return null;return out;
}
export function stageTemplate(stage,b,outputs){
 const notes=b.notes?'\nملاحظات المراجعة: '+b.notes:'';
 if(stage==='analysis')return `ملخص يدوي للمراجعة، وليس تحليل صور أو ذكاء اصطناعي\nالمنتج: ${b.title}\nالمواصفات التي أدخلها التاجر: ${b.description}\nالجمهور المقترح من التاجر: ${b.audience||'غير محدد، يحتاج تحديد'}\nالسعر المكتوب: ${b.price||'غير محدد'}\nالعرض المكتوب: ${b.offer||'بدون عرض مسجل'}\nراجع صحة المواصفات والسعر وأي ادعاء قبل استخدام النص.${notes}`;
 if(stage==='copy')return `قالب نص وفويس محلي، ليس تسجيلًا صوتيًا\nافتتاحية: بتدور على ${b.title}؟\nالمعلومة الأساسية: ${b.description}\n${b.price?'السعر المكتوب للمراجعة: '+b.price:'أضف السعر المراجع قبل النشر.'}\n${b.offer?'العرض المكتوب للمراجعة: '+b.offer:''}\nدعوة للتواصل: ابعتلنا نسأل عن احتياجك ونراجع التفاصيل معاك.\nراجع الادعاءات والتوفر، ولا تضف ضمانًا أو نتيجة غير موثقة.${notes}`;
 if(stage==='ugc')return `قالب تصوير UGC محلي، لا فيديو مولد\nلقطة1: اعرض المنتج ${b.title} بوضوح من غير فلتر يغيّر شكله.\nلقطة2: صوّر المواصفات المسجلة: ${b.description}\nلقطة3: وضّح طريقة الاستخدام فقط لو معروفة ومراجعة.\nلقطة4: اعرض السعر أو العرض بعد مراجعته، ثم دعوة للتواصل.\nمرجع النص المعتمد:\n${outputs.copy}\nلا تختلق تجربة عميل أو شهادة أو نتيجة.${notes}`;
 return `موجز تصميم محلي، لا صورة مولدة\nاسم المنتج: ${b.title}\nمقاس مقترح: مربع1:1\nالتكوين: صورة المنتج الحقيقية في المنتصف، عنوان واضح، ومساحة للنص.\nالعنوان: ${b.title}\nالنص المراجع:\n${outputs.copy}\nلا تستخدم صور منافسين أو شعارات غير مرخصة. راجع حقوق أي صورة قبل رفعها لأي منصة.${notes}`;
}
