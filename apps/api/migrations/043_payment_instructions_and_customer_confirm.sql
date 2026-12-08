-- 043: بيانات استقبال التحويل للتاجر + تأكيد العميل داخل المحادثة.
-- 1) tenant_payment_instructions: رقم فودافون كاش / عنوان إنستاباي (IPA) / ملاحظة
--    الاستلام — معلومات يشاركها الوكيل مع العملاء. الكتابة للمالك فقط عبر دالة
--    محددة الصلاحية تتحقق من عضوية المالك لحظيًا، وكل تغيير يُسجَّل في جدول تدقيق
--    (قيم قديمة وجديدة ومن غيّر ومتى). لا قراءة ولا كتابة مباشرة على الجدولين من
--    wakeel_app إطلاقًا — الدوال فقط. مفتاح قناة مسرب يقرأ البيانات (هي للمشاركة
--    أصلًا) لكنه لا يستطيع تغييرها ولا قراءة سجل التدقيق.
-- 2) customer_confirmed: حالة جديدة بين الملخص والتأكيد — العميل يؤكد طلبه من
--    قناته، والمالك ما زال يؤكد (وخصم المخزون عنده فقط). التأكيد مقصور على قناة
--    الأوردر نفسها عبر سياق القناة الحي، وidempotent، وممنوع على غير الملخص.
--    قيد معروف: الربط بمحادثة بعينها غير مخزن على الأوردر بعد — التأكيد بحدود
--    القناة، وتعميق الربط لكل محادثة خطوة لاحقة.

alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('summary','customer_confirmed','confirmed','shipped','delivered','canceled'));

create table if not exists tenant_payment_instructions (
  tenant_id text primary key references tenants(id) on delete cascade,
  vodafone_cash_number text,
  instapay_address text,
  cash_note text,
  updated_by text,
  updated_at timestamptz not null default now()
);
create table if not exists tenant_payment_instructions_audit (
  id bigserial primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  changed_by text not null,
  changed_at timestamptz not null default now(),
  old_values jsonb,
  new_values jsonb not null
);
alter table tenant_payment_instructions enable row level security;
alter table tenant_payment_instructions_audit enable row level security;
revoke all on tenant_payment_instructions from public, wakeel_app;
revoke all on tenant_payment_instructions_audit from public, wakeel_app;

create or replace function set_payment_instructions(
  p_vodafone_cash_number text, p_instapay_address text, p_cash_note text
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
  v_old json;
  v_new json;
begin
  if v_tenant is null or v_user is null or v_user = '' then
    raise exception 'set_payment_instructions: session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships where tenant_id = v_tenant and user_id = v_user and role = 'owner') then
    raise exception 'set_payment_instructions: owner only' using errcode = '42501';
  end if;
  -- ملاحظة: فحص NUL يحدث في طبقة JS قبل الوصول — PG يرفض المحرف أصلًا في text
  if (p_vodafone_cash_number is not null and p_vodafone_cash_number !~ '^01[0-9]{9}$')
     or (p_instapay_address is not null and length(p_instapay_address) > 120)
     or (p_cash_note is not null and length(p_cash_note) > 500) then
    return json_build_object('error', 'رقم فودافون كاش 01xxxxxxxxx، عنوان إنستاباي حتى 120 حرف، الملاحظة حتى 500 حرف — بلا محارف غير صالحة');
  end if;
  select json_build_object('vodafoneCashNumber', t.vodafone_cash_number, 'instapayAddress', t.instapay_address, 'cashNote', t.cash_note)
    into v_old from tenant_payment_instructions t where t.tenant_id = v_tenant;
  insert into tenant_payment_instructions (tenant_id, vodafone_cash_number, instapay_address, cash_note, updated_by, updated_at)
  values (v_tenant, nullif(btrim(p_vodafone_cash_number), ''), nullif(btrim(p_instapay_address), ''), nullif(btrim(p_cash_note), ''), v_user, now())
  on conflict (tenant_id) do update set
    vodafone_cash_number = excluded.vodafone_cash_number,
    instapay_address = excluded.instapay_address,
    cash_note = excluded.cash_note,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;
  v_new := json_build_object('vodafoneCashNumber', nullif(btrim(p_vodafone_cash_number), ''),
                             'instapayAddress', nullif(btrim(p_instapay_address), ''),
                             'cashNote', nullif(btrim(p_cash_note), ''));
  insert into tenant_payment_instructions_audit (tenant_id, changed_by, old_values, new_values)
  values (v_tenant, v_user, v_old, v_new);
  return json_build_object('ok', true, 'instructions', v_new);
end $$;

-- قراءة بيانات الاستقبال: لسياق قناة صالح (ليشاركها الوكيل مع العميل) أو لعضو
-- بالمتجر بسياق جلسة. غير ذلك 42501.
create or replace function get_payment_instructions() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
begin
  if v_tenant is null then
    raise exception 'get_payment_instructions: tenant context required' using errcode = '42501';
  end if;
  if not tenant_channel_ctx_valid() and not exists (
    select 1 from memberships where tenant_id = v_tenant and user_id = coalesce(v_user, '')) then
    raise exception 'get_payment_instructions: channel context or membership required' using errcode = '42501';
  end if;
  return (select json_build_object(
      'vodafoneCashNumber', t.vodafone_cash_number,
      'instapayAddress', t.instapay_address,
      'cashNote', t.cash_note,
      'updatedAt', t.updated_at)
    from tenant_payment_instructions t where t.tenant_id = v_tenant);
end $$;

-- سجل التدقيق: للمالك بسياق جلسة فقط — القناة لا تقرأه أبدًا.
create or replace function get_payment_instructions_audit() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
begin
  if v_tenant is null or v_user is null or v_user = ''
     or not exists (select 1 from memberships where tenant_id = v_tenant and user_id = v_user and role = 'owner') then
    raise exception 'get_payment_instructions_audit: owner session required' using errcode = '42501';
  end if;
  return coalesce((select json_agg(json_build_object(
      'changedBy', a.changed_by, 'changedAt', a.changed_at,
      'oldValues', a.old_values, 'newValues', a.new_values) order by a.id desc)
    from tenant_payment_instructions_audit a where a.tenant_id = v_tenant), '[]'::json);
end $$;

-- تأكيد العميل لطلبه من قناته: الملخص فقط → customer_confirmed. المخزون لا يُخصم
-- هنا؛ تأكيد المالك (وخصمه) خطوة منفصلة كما كانت.
create or replace function channel_order_confirm(p_order_id text) returns json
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
  if not found then
    return json_build_object('error', 'أوردر غير موجود');
  end if;
  if o.source_channel_id is distinct from v_channel then
    return json_build_object('error', 'أوردر غير موجود'); -- موحّد: لا إفصاح عن وجوده لقناة أخرى
  end if;
  if o.status = 'customer_confirmed' then
    return json_build_object('ok', true, 'already', true, 'orderId', o.id, 'status', o.status);
  end if;
  if o.status <> 'summary' then
    return json_build_object('error', 'لا يمكن تأكيد هذا الطلب الآن');
  end if;
  update orders set status = 'customer_confirmed' where id = o.id;
  return json_build_object('ok', true, 'orderId', o.id, 'status', 'customer_confirmed');
end $$;

revoke all on function set_payment_instructions(text, text, text) from public;
revoke all on function get_payment_instructions() from public;
revoke all on function get_payment_instructions_audit() from public;
revoke all on function channel_order_confirm(text) from public;
grant execute on function set_payment_instructions(text, text, text) to wakeel_app;
grant execute on function get_payment_instructions() to wakeel_app;
grant execute on function get_payment_instructions_audit() to wakeel_app;
grant execute on function channel_order_confirm(text) to wakeel_app;
