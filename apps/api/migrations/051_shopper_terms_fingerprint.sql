-- 051 (مراجعة 26): إخراج حالة تحقق الدفع من بصمة شروط الطلب.
-- بصمة 047 كانت تشمل payment_status، فتوثيق المالك لوصول تحويل (فعله هو، لا
-- تغيير في شروط يراها المتسوّق: منتج/كمية/سعر/شحن/إجمالي/اسم/هاتف/عنوان/طريقة
-- ومرجع دفع) يبطل كل موافقة قائمة على الشروط: أوردر تحويل يوثَّق قبل موافقة
-- المتسوّق يصير غير قابل للتأكيد أبدًا بالبصمة المعروضة (409 دائم)، وتأكيد
-- التاجر بعد تحققه بنفسه كان يتطلب إعادة قراءة بلا داعٍ.
-- الآن البصمة تغطي شروط الطلب فقط. بوابات المال لا تضعف إطلاقًا:
-- التأكيد التلقائي (049/050) يشترط cod أو payment_status=verified لحظة التأكيد،
-- وتأكيد التاجر (repo) يشترط التحقق أو تجاوز مالك موثّق — توثيق الدفع يظل
-- مسجّلًا ومدققًا ويحدّث العرض فورًا (إبطال الاستعلامات)، لكنه لا يبطل
-- موافقة صالحة على شروط ثابتة.

create or replace function order_terms_fingerprint(
  p_product_id text, p_qty integer, p_unit_price numeric, p_shipping numeric, p_total numeric,
  p_customer_name text, p_phone text, p_governorate text, p_address_details text,
  p_landmark text, p_notes text, p_payment_method text, p_payment_reference text
) returns text
language sql immutable as $$
  select md5(concat_ws('|',
    coalesce(p_product_id, ''), coalesce(p_qty::text, ''), coalesce(p_unit_price::text, ''),
    coalesce(p_shipping::text, ''), coalesce(p_total::text, ''),
    coalesce(p_customer_name, ''), coalesce(p_phone, ''), coalesce(p_governorate, ''),
    coalesce(p_address_details, ''), coalesce(p_landmark, ''), coalesce(p_notes, ''),
    coalesce(p_payment_method, ''), coalesce(p_payment_reference, '')));
$$;

drop function if exists order_terms_fingerprint(text, integer, numeric, numeric, numeric, text, text, text, text, text, text, text, text, text);

create or replace function orders_terms_fingerprint_trg() returns trigger
language plpgsql as $$
begin
  new.terms_fingerprint := order_terms_fingerprint(
    new.product_id, new.qty, new.unit_price, new.shipping, new.total,
    new.customer_name, new.phone, new.governorate, new.address_details,
    new.landmark, new.notes, new.payment_method, new.payment_reference);
  return new;
end $$;

-- إعادة حساب البصمة للصفوف القائمة بالتعريف الجديد
update orders set qty = qty;
