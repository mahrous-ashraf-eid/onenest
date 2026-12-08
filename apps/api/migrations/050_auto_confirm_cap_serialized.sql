-- 050 (مراجعة 26): سقف التأكيد التلقائي للساعة كان عدًّا ثم إدراجًا تحت READ
-- COMMITTED — موافقتان متزامنتان لأوردرين مختلفين كانتا تريان العدد نفسه
-- فتتجاوزان السقف معًا. الإصلاح بنفس نمط 040 (تسلسل المخزون): قفل استشاري
-- على المستأجر داخل المعاملة يجعل فحص السقف والخصم والإدراج قسمًا حرجًا واحدًا —
-- الثانية تنتظر حتى commit الأولى ثم تقرأ عددًا يشملها، فيصمد السقف تحت أي
-- تزامن، لا تحت شكل الحمل الذي رُصد فقط. تغيير السياسة (upsert على صف المستأجر)
-- يتزامن مع نفس القفل عبر قفل الصف في set_auto_confirm_policy.
-- لا تعديل على ترحيل 049 المدقق — استبدال الدالة بترحيل جديد.

create or replace function auto_confirm_if_policy(p_order_id text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_channel text := current_setting('app.channel_id', true);
  o orders%rowtype;
  v_price numeric(10,2);
  v_stock integer;
  v_policy record;
  v_recent int;
begin
  if not tenant_channel_ctx_valid() then
    raise exception 'auto_confirm_if_policy: valid channel context required' using errcode = '42501';
  end if;
  select * into v_policy from tenant_auto_confirm_policy where tenant_id = v_tenant;
  if not found or v_policy.enabled is not true then
    return json_build_object('ok', true, 'auto', false, 'reason', 'disabled');
  end if;
  -- القسم الحرج: كل فحوص السقف والخصم والإدراج متسلسلة لكل مستأجر حتى نهاية
  -- المعاملة. READ COMMITTED يكفي هنا لأن المنتظر يبدأ عدّه بعد commit المانح.
  perform pg_advisory_xact_lock(hashtext('auto_confirm:' || v_tenant));
  -- إعادة قراءة السياسة داخل القسم الحرج: تغيير مالك متزامن (تعطيل/خفض سقف)
  -- لا يتجاوز بموافقة بدأت قبله — القفل على الصف في set_auto_confirm_policy
  -- يجعل التغيير إما قبل القسم الحرج أو بعده، لا خلاله.
  select * into v_policy from tenant_auto_confirm_policy where tenant_id = v_tenant;
  if v_policy.enabled is not true then
    return json_build_object('ok', true, 'auto', false, 'reason', 'disabled');
  end if;
  select * into o from orders where id = p_order_id and tenant_id = v_tenant for update;
  if not found then
    return json_build_object('error', 'أوردر غير موجود', 'status404', true);
  end if;
  if not exists (select 1 from conversations c
                  where c.id = o.source_conversation_id and c.tenant_id = v_tenant and c.channel_id = v_channel) then
    return json_build_object('ok', true, 'auto', false, 'reason', 'not-channel-order');
  end if;
  if o.status = 'confirmed' then
    return json_build_object('ok', true, 'auto', exists (select 1 from auto_confirm_log where order_id = o.id), 'already', true);
  end if;
  if o.status <> 'customer_confirmed' then
    return json_build_object('ok', true, 'auto', false, 'reason', 'not-customer-confirmed');
  end if;
  if not (o.payment_method = 'cod' or o.payment_status = 'verified') then
    return json_build_object('ok', true, 'auto', false, 'reason', 'payment-unverified');
  end if;
  if o.total > v_policy.max_total then
    return json_build_object('ok', true, 'auto', false, 'reason', 'over-max-total');
  end if;
  select count(*)::int into v_recent from auto_confirm_log
   where tenant_id = v_tenant and created_at > now() - interval '1 hour';
  if v_recent >= v_policy.per_hour_cap then
    return json_build_object('ok', true, 'auto', false, 'reason', 'over-hour-cap');
  end if;
  select p.price into v_price from products p where p.id = o.product_id;
  if v_price is distinct from o.unit_price then
    return json_build_object('ok', true, 'auto', false, 'reason', 'price-changed');
  end if;
  update products set stock = stock - o.qty where id = o.product_id and stock >= o.qty returning stock into v_stock;
  if not found then
    return json_build_object('ok', true, 'auto', false, 'reason', 'stock-short');
  end if;
  update orders set status = 'confirmed' where id = o.id;
  insert into auto_confirm_log (tenant_id, order_id, total) values (v_tenant, o.id, o.total);
  return json_build_object('ok', true, 'auto', true, 'orderId', o.id, 'status', 'confirmed', 'stockLeft', v_stock);
end $$;
revoke all on function auto_confirm_if_policy(text) from public;
grant execute on function auto_confirm_if_policy(text) to wakeel_app;

-- تغيير السياسة يأخذ القفل نفسه (عبر قفل صف المستأجر في جدول السياسة) حتى لا
-- يتداخل مع قسم حرج جارٍ: upsert ينتظر، والمحاولة الجارية تكمل بالسياسة القديمة
-- ثم تلتزم المحاولات التالية بالجديدة.
create or replace function set_auto_confirm_policy(
  p_enabled boolean, p_max_total numeric, p_per_hour_cap integer
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
  v_old json;
  v_new json;
begin
  if not tenant_ctx_valid() then
    raise exception 'set_auto_confirm_policy: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships where tenant_id = v_tenant and user_id = v_user and role = 'owner') then
    raise exception 'set_auto_confirm_policy: owner only' using errcode = '42501';
  end if;
  if p_enabled is null or p_max_total is null or p_per_hour_cap is null
     or p_max_total < 0 or p_max_total > 1000000
     or p_per_hour_cap < 1 or p_per_hour_cap > 500 then
    return json_build_object('error', 'القيم: تفعيل صريح، سقف إجمالي 0..1000000، سقف معدل 1..500');
  end if;
  perform pg_advisory_xact_lock(hashtext('auto_confirm:' || v_tenant));
  select json_build_object('enabled', t.enabled, 'maxTotal', t.max_total, 'perHourCap', t.per_hour_cap)
    into v_old from tenant_auto_confirm_policy t where t.tenant_id = v_tenant;
  insert into tenant_auto_confirm_policy (tenant_id, enabled, max_total, per_hour_cap, updated_by, updated_at)
  values (v_tenant, p_enabled, p_max_total, p_per_hour_cap, v_user, now())
  on conflict (tenant_id) do update set
    enabled = excluded.enabled, max_total = excluded.max_total, per_hour_cap = excluded.per_hour_cap,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  v_new := json_build_object('enabled', p_enabled, 'maxTotal', p_max_total, 'perHourCap', p_per_hour_cap);
  insert into tenant_auto_confirm_policy_audit (tenant_id, changed_by, old_values, new_values)
  values (v_tenant, v_user, v_old, v_new);
  return json_build_object('ok', true, 'policy', v_new);
end $$;
revoke all on function set_auto_confirm_policy(boolean, numeric, integer) from public;
grant execute on function set_auto_confirm_policy(boolean, numeric, integer) to wakeel_app;
