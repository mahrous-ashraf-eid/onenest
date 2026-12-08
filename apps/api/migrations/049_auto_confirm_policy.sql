-- 049: سياسة التأكيد التلقائي بحدود المالك — خطوة الطيار المستقل في إطار صريح.
-- الاتجاه المنتجي: أوردر القناة الذي وافق عليه المتسوّق على شروطه الدقيقة (بصمة 047
-- عبر channel_order_confirm) لا يلزم أن ينتظر نقرة المالك في كل مرة. المالك يضبط
-- سياسة (تفعيل + سقف إجمالي + سقف أوردرات/ساعة)، والتأكيد التلقائي لا يعمل إلا:
--   1) بعد موافقة عميل موثقة بالبصمة (status = customer_confirmed)، و
--   2) لدفع عند الاستلام أو تحويل موثَّق الوصول فقط — «مؤكد» لا يعني «مدفوع»،
--      ولا تأكيد تلقائي لتحويل غير متحقق مهما كانت السياسة، و
--   3) ضمن سقف الإجمالي وسقف المعدل، وبسعر منتج لم يتغير، ومخزون يكفي.
-- كل تأكيد تلقائي يُسجَّل في auto_confirm_log (المالك يراجعه) والساعة تُحسب منه.
-- السياسة تُضبط بجلسة مالك موقعة حية (نمط 046) مع سجل تدقيق قديم/جديد.
-- القناة لا تضبط السياسة ولا تقرأ التدقيق — تستدعي دالة المحاولة فقط بعد موافقة العميل.

create table if not exists tenant_auto_confirm_policy (
  tenant_id text primary key references tenants(id) on delete cascade,
  enabled boolean not null default false,
  max_total numeric(10,2) not null default 1000,
  per_hour_cap integer not null default 20,
  updated_by text,
  updated_at timestamptz
);
revoke all on tenant_auto_confirm_policy from public;

create table if not exists tenant_auto_confirm_policy_audit (
  id bigserial primary key,
  tenant_id text not null,
  changed_by text not null,
  old_values json,
  new_values json,
  created_at timestamptz not null default now()
);
revoke all on tenant_auto_confirm_policy_audit from public;

create table if not exists auto_confirm_log (
  id bigserial primary key,
  tenant_id text not null,
  order_id text not null unique,
  total numeric(10,2) not null,
  created_at timestamptz not null default now()
);
revoke all on auto_confirm_log from public;

-- ضبط السياسة: مالك بجلسة موقعة حية فقط + تدقيق بالقيم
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

-- قراءة السياسة: أي عضو بجلسة موقعة (القناة لا تقرأها — لا حاجة لها)
create or replace function get_auto_confirm_policy() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'get_auto_confirm_policy: signed live session context required' using errcode = '42501';
  end if;
  return coalesce(
    (select json_build_object('enabled', t.enabled, 'maxTotal', t.max_total, 'perHourCap', t.per_hour_cap,
                              'updatedBy', t.updated_by, 'updatedAt', t.updated_at)
       from tenant_auto_confirm_policy t where t.tenant_id = v_tenant),
    json_build_object('enabled', false, 'maxTotal', 1000, 'perHourCap', 20, 'updatedBy', null, 'updatedAt', null));
end $$;
revoke all on function get_auto_confirm_policy() from public;
grant execute on function get_auto_confirm_policy() to wakeel_app;

-- سجل التأكيدات التلقائية: المالك فقط
create or replace function get_auto_confirm_log(p_limit integer) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'get_auto_confirm_log: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships where tenant_id = v_tenant and user_id = v_user and role = 'owner') then
    raise exception 'get_auto_confirm_log: owner only' using errcode = '42501';
  end if;
  return json_build_object('log', coalesce((
    select json_agg(json_build_object('orderId', l.order_id, 'total', l.total, 'at', l.created_at)
                    order by l.created_at desc)
      from (select order_id, total, created_at from auto_confirm_log
             where tenant_id = v_tenant order by created_at desc
             limit least(greatest(coalesce(p_limit, 20), 1), 100)) l
  ), '[]'::json));
end $$;
revoke all on function get_auto_confirm_log(integer) from public;
grant execute on function get_auto_confirm_log(integer) to wakeel_app;

-- محاولة التأكيد التلقائي: تُستدعى من مسار القناة فقط بعد channel_order_confirm
-- الناجح في نفس المعاملة. «لا» ليست خطأ — الأوردر يبقى customer_confirmed لتأكيد
-- المالك اليدوي المعتاد؛ الدالة تعيد سبب الرفض ليسجّله المسار داخليًا فقط.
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
  select * into o from orders where id = p_order_id and tenant_id = v_tenant for update;
  if not found then
    return json_build_object('error', 'أوردر غير موجود', 'status404', true);
  end if;
  -- الأوردر القادم من هذه القناة تحديدًا: لا تأكيد تلقائي لأوردر أدخله المالك يدويًا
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
  -- بوابة المال الصارمة: كاش عند الاستلام أو تحويل موثَّق الوصول — غير ذلك ممنوع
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
  -- السعر الحالي يطابق ما وافق عليه العميل، والخصم ذرّي — نقص المخزون يتركه للمالك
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
