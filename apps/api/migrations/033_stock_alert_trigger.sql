-- 033: مزامنة تنبيه المخزون على مستوى قاعدة البيانات — لا تعقّب يدوي لمسارات الكتابة.
-- مراجعة الجولة الثامنة وجدت مسار إلغاء الأوردر المؤكد يعيد المخزون بلا مزامنة،
-- وحذّرت من مطاردة كل مسار على حدة. الحل البنيوي: trigger بعد أي تغيير في
-- stock أو low_stock_threshold أو status على products يزامن أحداث ذلك المنتج
-- في نفس المعاملة — يغطي كل مسار حالي ومستقبلي، بما فيه SQL المباشر، وبفحص
-- منتج واحد لا مسحًا كاملًا للنشاط. tenant_id يُشتق بنيويًا من صف المنتج نفسه
-- (لا مدخل من المتصل)، لذا security definer آمن هنا ويغني عن سياق التوقيع.
create or replace function sync_stock_alert_for_product() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- زوال الشرط يغلق أي حدث مفتوح للمنتج
  update stock_alert_events e set resolved_at = now()
  where e.tenant_id = new.tenant_id and e.product_id = new.id and e.resolved_at is null
    and not (new.status = 'active' and new.low_stock_threshold is not null and new.stock <= new.low_stock_threshold);
  -- تحقق الشرط بلا حدث مفتوح يفتح حدثًا واحدًا (الفهرس الفريد يمنع الازدواج)
  if new.status = 'active' and new.low_stock_threshold is not null and new.stock <= new.low_stock_threshold then
    insert into stock_alert_events (id, tenant_id, product_id, new_stock, threshold)
    values ('sae_' || gen_random_uuid()::text, new.tenant_id, new.id, new.stock, new.low_stock_threshold)
    on conflict do nothing;
  end if;
  return new;
end $$;

drop trigger if exists products_stock_alert_sync on products;
create trigger products_stock_alert_sync
after insert or update of stock, low_stock_threshold, status on products
for each row execute function sync_stock_alert_for_product();
