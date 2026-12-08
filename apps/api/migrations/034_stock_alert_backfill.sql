-- 034: ترقية وبذر — مراجعة الجولة العاشرة وجدت أن المنتجات القائمة تحت حدّها
-- قبل تفعيل مزامنة 033 لا تحصل على حدث مفتوح حتى أول كتابة لاحقة عليها.
-- هذه الترقية تفتح حدثًا واحدًا لكل منتج يحقق الشرط حاليًا وبلا حدث مفتوح،
-- بشكل غير قابل للتكرار الضار (إعادة التشغيل لا تُنشئ ازدواجًا).
insert into stock_alert_events (id, tenant_id, product_id, new_stock, threshold)
select 'sae_' || gen_random_uuid()::text, p.tenant_id, p.id, p.stock, p.low_stock_threshold
from products p
where p.status = 'active'
  and p.low_stock_threshold is not null
  and p.stock <= p.low_stock_threshold
  and not exists (
    select 1 from stock_alert_events e
    where e.product_id = p.id and e.resolved_at is null
  );
