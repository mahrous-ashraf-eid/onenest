-- 039: استقبال أوردرات حقيقية من قنوات الويبهوك — دالة محدّدة الصلاحية لا سياسة موسعة.
-- لماذا دالة لا سياسة INSERT: سياسة على orders كانت ستسمح لسياق قناة مُسرب بإدراج
-- أوردرات بإجماليات مختلقة. الدالة تحسب السعر والشحن والإجمالي من جداول القاعدة
-- فقط (لا قيمة مالية من الطلب)، تفرض سقف أوردرات لكل قناة، وتتحقق من سياق القناة
-- لحظيًا — مفتاح مُسرب يقدر فقط على ما تقدر عليه القناة الحقيقية نفسها: طلبات
-- صحيحة الحساب ضمن السقف، بلا قراءة منتجات ولا كتابة مباشرة.
-- جدول أسعار الشحن في SQL مصدره نفس قيم config.mjs — اختبار تراجع يمنع انحرافهما.
create table if not exists shipping_rates (
  governorate text primary key,
  price numeric(10,2) not null,
  status text not null default 'provisional'
);
insert into shipping_rates (governorate, price, status) values
  ('القاهرة', 60, 'provisional'),
  ('الجيزة', 60, 'provisional'),
  ('الإسكندرية', 70, 'provisional'),
  ('الغربية', 70, 'provisional')
on conflict (governorate) do nothing;

-- نسب الأوردر لقناة الويبهوك التي استلمته (سقف القناة + تشخيص مصدر البيع)
alter table orders add column if not exists source_channel_id text;
create index if not exists orders_channel_created
  on orders (source_channel_id, created_at) where source_channel_id is not null;

-- إنشاء أوردر «ملخص» من قناة: نفس دلالات addOrder تمامًا (لا خصم مخزون قبل التأكيد
-- الصريح، الإجمالي في SQL numeric، المحافظات المدعومة فقط) — بلا جلسة مستخدم.
-- يعيد json: {order:{...}} أو {error:'...'} للحالات التجارية؛ سياق غير صالح = استثناء.
create or replace function channel_order_create(
  p_product_id text, p_qty integer, p_customer_name text, p_phone text, p_governorate text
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
begin
  if not tenant_channel_ctx_valid() then
    raise exception 'channel_order_create: valid channel context required' using errcode = '42501';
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
  select price into v_ship from shipping_rates where governorate = p_governorate;
  if not found then
    return json_build_object('error', 'محافظة غير مدعومة للشحن حاليًا');
  end if;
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
    return json_build_object('error', 'المخزون لا يكفي', 'status409', true, 'stock', p.stock);
  end if;
  insert into orders (id, tenant_id, product_id, qty, customer_name, phone, governorate,
                      status, unit_price, shipping, total, summary_at, source_channel_id)
  values (v_id, v_tenant, p.id, p_qty, btrim(p_customer_name), p_phone, p_governorate,
          'summary', p.price, v_ship, (p.price * p_qty + v_ship), now(), v_channel);
  return (select json_build_object(
    'order', json_build_object(
      'id', o.id, 'status', o.status, 'unitPrice', o.unit_price::float8,
      'shipping', o.shipping::float8, 'total', o.total::float8,
      'productId', o.product_id, 'productTitle', p.title, 'qty', o.qty, 'sourceChannelId', o.source_channel_id))
    from orders o where o.id = v_id);
end;
$$;
revoke all on function channel_order_create(text, integer, text, text, text) from public;
grant execute on function channel_order_create(text, integer, text, text, text) to wakeel_app;
