(function(){
const H={
 pTitle:['اسم المنتج زي ما العميل هيشوفه. مثال: «تيشيرت قطن أوفرسايز».','Name as the customer will see it. Example: "Oversize cotton tee".'],
 pKind:['«منتج سلعي» = حاجة بتتشحن. «خدمة بمواعيد» = حاجة بتتحجز في معاد.','"Goods" ships to the customer. "Service" is booked at a time slot.'],
 pPrice:['السعر بالجنيه. نبيه بيقوله للعميل زي ما هو، من غير الشحن.','Price in EGP. Nabih quotes it as is, without shipping.'],
 pStock:['عدد القطع المتاحة. لما يخلص نبيه بيقول للعميل إنه خلص ومش بياخد أوردر.','Pieces in stock. When it hits 0 Nabih says it is sold out and takes no order.'],
 pDuration:['مدة الخدمة بالدقايق، عشان المواعيد ما تتداخلش.','Service length in minutes, so slots do not overlap.']
};
const O=[['اسم العميل ورقم تليفونه','Customer name and phone'],['عنوان التوصيل','Delivery address'],['وقت تسجيل الأوردر','When the order was recorded'],['المنتج والكمية','Product and quantity'],['السعر + الشحن','Price + shipping'],['مرحلة الأوردر: جديد، مأكد، اتشحن، اتسلم','Order stage: new, confirmed, shipped, delivered'],['الخطوة اللي تعملها دلوقتي','The step you take now']];
function en(){return typeof hdRoot!=='undefined'&&hdRoot.lang==='en';}
function paint(){const e=en();
 for(const id in H){const f=document.getElementById(id);if(!f)continue;const host=f.closest('label')||f;let p=host.parentNode.querySelector('[data-hint-for="'+id+'"]');if(!p){p=document.createElement('small');p.className='mut fieldHint';p.dataset.hintFor=id;host.after(p);}p.textContent=H[id][e?1:0];}
 document.querySelectorAll('.orderHead span').forEach((s,i)=>{if(O[i]){s.title=O[i][e?1:0];s.setAttribute('aria-label',O[i][e?1:0]);}});
}
document.addEventListener('click',()=>setTimeout(paint,80));paint();setInterval(paint,3000);
})();
