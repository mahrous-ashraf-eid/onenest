-- 059: ربط ترقية المسودة ← أوردر القناة — نسب (provenance) لا تفويض.
-- حين يحوّل محوّل القناة تأكيد المتسوق إلى حدث أوردر، يستطيع تمرير quoteId للمسودة
-- التي بُني عليها؛ يُسجَّل على الأوردر كمصدر تتبع فقط. المسودة لا تفوّض شيئًا أبدًا:
-- لا تحقق من حالتها هنا بأي شكل، والبوابات القائمة كلها (محادثة القناة، الهاتف،
-- العنوان التفصيلي 041، طريقة الدفع 042، السعر/الإجمالي من القاعدة، المخزون، سقف
-- القناة 040، مقبض المتسوق 052) تنطبق مستقلة كما في أي حدث أوردر بلا مسودة.
-- missingFields فارغة في المسودة ليست دليل عنوان مُتحقق — كشف الحقول heuristic عرضي.
-- التحقق من المرجع بنيوي في الدالة لا في طبقة التطبيق: مرجع يشير لمحادثة أخرى أو
-- منتج/كمية مختلفين = حدث غير متسق يُرفض 409 بلا أوردر، ومرجع مستأجر آخر لا يوجد
-- أصلًا من داخل سياق القناة (tenant-bound) فيُرفض بالرمز الموحد نفسه بلا كشف وجود.
alter table orders add column if not exists source_quote_id text references sales_quotes(id);
create index if not exists orders_source_quote on orders (source_quote_id) where source_quote_id is not null;

drop function if exists channel_order_create(text, integer, text, text, text, text, text, text, text, text, text, text);
create or replace function channel_order_create(
  p_product_id text, p_qty integer, p_customer_name text, p_phone text, p_governorate text,
  p_address_details text, p_landmark text, p_notes text, p_payment_method text, p_payment_reference text,
  p_conversation_id text, p_shopper_handle text, p_quote_id text default null
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p products%rowtype;
  v_ship numeric(10,2);
  v_tenant text := current_setting('app.tenant_id', true);
  v_channel text := current_setting('app.channel_id', true);
  v_id text := 'ord_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 18);
  v_cap int := 30; -- سقف أوردرات القناة: 30/ساعة — ثابت موثق، ضبطه بتغيير ترحيل لاحق
  v_recent int;
  v_pay text := coalesce(nullif(btrim(coalesce(p_payment_method, '')), ''), 'cod');
  v_pay_status text;
  v_shopper text;
begin
  if not tenant_channel_ctx_valid() then
    raise exception 'channel_order_create: valid channel context required' using errcode = '42501';
  end if;
  if p_conversation_id is null or not exists (
    select 1 from conversations where id = p_conversation_id and tenant_id = v_tenant and channel_id = v_channel) then
    return json_build_object('error', 'محادثة غير موجودة', 'status404', true);
  end if;
  -- مرجع المسودة: نسب فقط. يجب أن يطابق محادثة الحدث ومنتجه وكميته — بلا أي شرط حالة:
  -- حالة المسودة ليست بوابة بأي اتجاه، والأوردر يقوم على بواباته المستقلة وحدها.
  if p_quote_id is not null then
    if length(p_quote_id) > 40 then
      return json_build_object('error', 'مرجع المسودة غير صالح', 'status409', true);
    end if;
    if not exists (
      select 1 from sales_quotes
       where id = p_quote_id and tenant_id = v_tenant
         and conversation_id = p_conversation_id
         and product_id = p_product_id and qty = p_qty) then
      return json_build_object('error', 'مرجع المسودة لا يطابق تفاصيل الطلب أو المحادثة', 'status409', true);
    end if;
  end if;
  -- مقبض المتسوّق: صراحة من المحوّل، وإلا المشارك المثبَّت على المحادثة
  v_shopper := coalesce(
    nullif(btrim(coalesce(p_shopper_handle, '')), ''),
    (select c.external_participant from conversations c where c.id = p_conversation_id));
  if p_shopper_handle is not null and (length(p_shopper_handle) > 60 or p_shopper_handle ~ '[\x00-\x1f]') then
    return json_build_object('error', 'مقبض المتسوّق نص حتى 60 حرفًا بلا محارف تحكم');
  end if;
  if p_qty is null or p_qty < 1 or p_qty > 1000 then
    return json_build_object('error', 'الكمية عدد صحيح من 1 إلى 1000');
  end if;
  if p_customer_name is null or length(btrim(p_customer_name)) = 0 or length(btrim(p_customer_name)) > 120 then
    return json_build_object('error', 'اسم العميل نص من 1 إلى 120 حرف');
  end if;
  if p_phone is null or p_phone !~ '^01[0-9]{9}$' then
    return json_build_object('error', 'رقم هاتف مصري غير صالح — الصيغة 01xxxxxxxxx');
  end if;
  if p_address_details is null or length(btrim(p_address_details)) = 0 or length(btrim(p_address_details)) > 500 then
    return json_build_object('error', 'العنوان التفصيلي مطلوب (حتى 500 حرف)');
  end if;
  if p_landmark is not null and length(p_landmark) > 200 then
    return json_build_object('error', 'العلامة المميزة حتى 200 حرف');
  end if;
  if p_notes is not null and length(p_notes) > 1000 then
    return json_build_object('error', 'الملاحظات حتى 1000 حرف');
  end if;
  if v_pay not in ('cod', 'vodafone_cash', 'instapay') then
    return json_build_object('error', 'طرق الدفع: عند الاستلام أو فودافون كاش أو إنستاباي');
  end if;
  if p_payment_reference is not null and length(p_payment_reference) > 120 then
    return json_build_object('error', 'مرجع الدفع حتى 120 حرف');
  end if;
  select price into v_ship from shipping_rates where governorate = p_governorate;
  if not found then
    return json_build_object('error', 'محافظة غير مدعومة للشحن حاليًا');
  end if;
  perform pg_advisory_xact_lock(hashtext(v_channel));
  select count(*)::int into v_recent from orders
   where source_channel_id = v_channel and created_at > now() - interval '1 hour';
  if v_recent >= v_cap then
    return json_build_object('error', 'تجاوزت القناة سقف الأوردرات الجديدة للساعة — أعد المحاولة لاحقًا', 'status429', true);
  end if;
  select * into p from products
   where id = p_product_id and tenant_id = v_tenant and status = 'active';
  if not found then
    return json_build_object('error', 'منتج غير موجود', 'status404', true);
  end if;
  if p.stock < p_qty then
    return json_build_object('error', 'المخزون لا يكفي', 'status409', true);
  end if;
  v_pay_status := case when v_pay = 'cod' then 'unpaid' else 'awaiting_verification' end;
  insert into orders (id, tenant_id, product_id, qty, customer_name, phone, governorate,
                      address_details, landmark, notes, payment_method, payment_status, payment_reference,
                      status, unit_price, shipping, total, summary_at, source_channel_id, source_conversation_id,
                      shopper_handle, source_quote_id)
  values (v_id, v_tenant, p.id, p_qty, btrim(p_customer_name), p_phone, p_governorate,
          btrim(p_address_details), nullif(btrim(coalesce(p_landmark, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
          v_pay, v_pay_status, nullif(btrim(coalesce(p_payment_reference, '')), ''),
          'summary', p.price, v_ship, (p.price * p_qty + v_ship), now(), v_channel, p_conversation_id,
          v_shopper, p_quote_id);
  return (select json_build_object(
    'order', json_build_object(
      'id', o.id, 'status', o.status, 'unitPrice', o.unit_price::float8,
      'shipping', o.shipping::float8, 'total', o.total::float8,
      'termsFingerprint', o.terms_fingerprint, 'shopperHandle', o.shopper_handle,
      'productId', o.product_id, 'productTitle', p.title, 'qty', o.qty, 'sourceChannelId', o.source_channel_id,
      'sourceConversationId', o.source_conversation_id, 'sourceQuoteId', o.source_quote_id,
      'addressDetails', o.address_details, 'landmark', o.landmark, 'notes', o.notes,
      'paymentMethod', o.payment_method, 'paymentStatus', o.payment_status))
    from orders o where o.id = v_id);
end $$;
revoke all on function channel_order_create(text, integer, text, text, text, text, text, text, text, text, text, text, text) from public;
grant execute on function channel_order_create(text, integer, text, text, text, text, text, text, text, text, text, text, text) to wakeel_app;
