-- 035: ترقية — تصفية الأحداث المفتوحة المتقادمة. مراجعة الجولة الحادية عشرة:
-- 034 بذر الأحداث الناقصة فقط، ولم يغلق أحداثًا مفتوحة لمنتجات زال عنها الشرط
-- (مخزون فوق الحد، مؤرشف، أو بلا حد) قبل تفعيل مزامنة 033. الكتابة التالية
-- كانت ستصححها عبر الزناد، لكن الترقية يجب أن تسوّي البيانات القائمة بنفسها.
-- نفس محمول الشرط في الزناد بالضبط؛ غير ضارة عند إعادة التشغيل.
update stock_alert_events e set resolved_at = now()
from products p
where p.id = e.product_id
  and e.resolved_at is null
  and not (p.status = 'active' and p.low_stock_threshold is not null and p.stock <= p.low_stock_threshold);
