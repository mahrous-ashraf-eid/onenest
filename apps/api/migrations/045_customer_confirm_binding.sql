-- 045: ربط تأكيد العميل بالمحادثة والشروط الحالية + أثر تدقيقي لتجاوز الدفع.
-- مراجعة 22: تأكيد مقصور على القناة فقط لا يثبت أن العميل صاحب الطلب هو من أكّد.
-- الآن الأوردر يخزن محادثته (source_conversation_id) والتأكيد يشترط نفس المحادثة
-- (بإثبات ملكيتها للقناة) ونفس الإجمالي الحالي — تغيّر الشروط يبطل التأكيد.
-- تجاوز الشحن بلا تحصيل (allowUnpaid) صار يوثّق من نفّذه ومتى على الأوردر نفسه.
alter table orders add column if not exists source_conversation_id text;
alter table orders add column if not exists customer_confirmed_at timestamptz;
alter table orders add column if not exists unpaid_override_by text;
alter table orders add column if not exists unpaid_override_at timestamptz;

-- توقيع جديد بإحدى عشرة وسيطة (+المحادثة). العشر المدققة تُسقَط — بلا تعديل ترحيل مدقق.
drop function if exists channel_order_create(text, integer, text, text, text, text, text, text, text, text);
create or replace function channel_order_create(
  p_product_id text, p_qty integer, p_customer_name text, p_phone text, p_governorate text,
  p_address_details text, p_landmark text, p_notes text, p_payment_method text, p_payment_reference text,
  p_conversation_id text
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
begin
  if not tenant_channel_ctx_valid() then
    raise exception 'channel_order_create: valid channel context required' using errcode = '42501';
  end if;
  -- المحادثة إلزامية ومملوكة لهذه القناة: الالتزام بالمحادثة أساس إثبات هوية المؤكِّد لاحقًا
  if p_conversation_id is null or not exists (
    select 1 from conversations where id = p_conversation_id and tenant_id = v_tenant and channel_id = v_channel) then
    return json_build_object('error', 'محادثة غير موجودة', 'status404', true);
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
  -- تسلسل السقف (040): قفل لكل قناة يجعل العدّ + الإدراج ذريين تحت التزامن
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
    -- لا رصيد دقيق في نتيجة الدالة نفسها (مراجعة 20): طالب القناة لا يستنتج المخزون
    return json_build_object('error', 'المخزون لا يكفي', 'status409', true);
  end if;
  v_pay_status := case when v_pay = 'cod' then 'unpaid' else 'awaiting_verification' end;
  insert into orders (id, tenant_id, product_id, qty, customer_name, phone, governorate,
                      address_details, landmark, notes, payment_method, payment_status, payment_reference,
                      status, unit_price, shipping, total, summary_at, source_channel_id, source_conversation_id)
  values (v_id, v_tenant, p.id, p_qty, btrim(p_customer_name), p_phone, p_governorate,
          btrim(p_address_details), nullif(btrim(coalesce(p_landmark, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
          v_pay, v_pay_status, nullif(btrim(coalesce(p_payment_reference, '')), ''),
          'summary', p.price, v_ship, (p.price * p_qty + v_ship), now(), v_channel, p_conversation_id);
  return (select json_build_object(
    'order', json_build_object(
      'id', o.id, 'status', o.status, 'unitPrice', o.unit_price::float8,
      'shipping', o.shipping::float8, 'total', o.total::float8,
      'productId', o.product_id, 'productTitle', p.title, 'qty', o.qty, 'sourceChannelId', o.source_channel_id,
      'sourceConversationId', o.source_conversation_id,
      'addressDetails', o.address_details, 'landmark', o.landmark, 'notes', o.notes,
      'paymentMethod', o.payment_method, 'paymentStatus', o.payment_status))
    from orders o where o.id = v_id);
end $$;

-- تأكيد العميل: نفس محادثة الأوردر المملوكة للقناة + نفس الإجمالي الحالي بالضبط.
-- إجمالي مختلف = الشروط تغيّرت منذ عرض الملخص → يُرفض حتى يُعاد عرض الشروط الحالية.
create or replace function channel_order_confirm(
  p_order_id text, p_conversation_id text, p_expected_total numeric
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_channel text := current_setting('app.channel_id', true);
  o orders%rowtype;
begin
  if not tenant_channel_ctx_valid() then
    raise exception 'channel_order_confirm: valid channel context required' using errcode = '42501';
  end if;
  select * into o from orders where id = p_order_id and tenant_id = v_tenant for update;
  -- موحّد: لا إفصاح عن الوجود عبر محادثة/قناة غير مالكة
  if not found or o.source_conversation_id is distinct from p_conversation_id
     or not exists (select 1 from conversations c
                     where c.id = p_conversation_id and c.tenant_id = v_tenant and c.channel_id = v_channel) then
    return json_build_object('error', 'أوردر غير موجود');
  end if;
  if o.status = 'customer_confirmed' then
    return json_build_object('ok', true, 'already', true, 'orderId', o.id, 'status', o.status);
  end if;
  if o.status <> 'summary' then
    return json_build_object('error', 'لا يمكن تأكيد هذا الطلب الآن');
  end if;
  if p_expected_total is null or o.total <> p_expected_total then
    return json_build_object('error', 'شروط الطلب تغيّرت — أعد عرض الملخص الحالي على العميل قبل تأكيده', 'staleTerms', true);
  end if;
  update orders set status = 'customer_confirmed', customer_confirmed_at = now() where id = o.id;
  return json_build_object('ok', true, 'orderId', o.id, 'status', 'customer_confirmed');
end $$;

revoke all on function channel_order_create(text, integer, text, text, text, text, text, text, text, text, text) from public;
revoke all on function channel_order_confirm(text, text, numeric) from public;
grant execute on function channel_order_create(text, integer, text, text, text, text, text, text, text, text, text) to wakeel_app;
grant execute on function channel_order_confirm(text, text, numeric) to wakeel_app;
-- التوقيع القديم ذو الوسيطة الواحدة يُسقَط
drop function if exists channel_order_confirm(text);
