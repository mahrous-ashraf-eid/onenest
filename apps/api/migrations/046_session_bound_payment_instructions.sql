-- 046 (blocker مراجعة 22): دوال بيانات الاستقبال كانت تثق بـ app.user_id مزوَّرًا
-- بلا توقيع جلسة — اتصال مباشر بدور التطبيق أو توقيع قناة مُسرب + user_id مزوّر
-- كان يغيّر رقم استقبال التحويل. التصحيح بنفس فئة 029: tenant_ctx_valid (توقيع
-- مربوط بجلسة حية ومستخدمها، والعضوية تُعاد قراءتها لحظيًا) + دور مالك حي.
-- القناة تحتفظ بالقراءة فقط عبر سياقها الموقّع، ولا تكتب ولا تقرأ التدقيق أبدًا.
-- هذه فئة سلطة متكررة: أي دالة امتياز تعتمد هوية مستخدم تلزم tenant_ctx_valid،
-- ولا يكفي current_setting('app.user_id') مجردًا — راجعنا الدوال القائمة (031/032
-- مربوطة بالجلسة أصلًا؛ 043 وحدها كانت الثغرة).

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
  -- سياق جلسة موقّع حي فقط: لا قبول لهوية مزوّرة ولا لتوقيع قناة
  if not tenant_ctx_valid() then
    raise exception 'set_payment_instructions: signed live session context required' using errcode = '42501';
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

create or replace function get_payment_instructions() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if v_tenant is null then
    raise exception 'get_payment_instructions: tenant context required' using errcode = '42501';
  end if;
  -- قناة موقّعة (ليشاركها الوكيل مع العميل) أو جلسة عضو حية موقّعة — غير ذلك مرفوض
  if not tenant_channel_ctx_valid() and not tenant_ctx_valid() then
    raise exception 'get_payment_instructions: channel or signed session context required' using errcode = '42501';
  end if;
  return (select json_build_object(
      'vodafoneCashNumber', t.vodafone_cash_number,
      'instapayAddress', t.instapay_address,
      'cashNote', t.cash_note,
      'updatedAt', t.updated_at)
    from tenant_payment_instructions t where t.tenant_id = v_tenant);
end $$;

create or replace function get_payment_instructions_audit() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_user text := current_setting('app.user_id', true);
begin
  if not tenant_ctx_valid()
     or not exists (select 1 from memberships where tenant_id = v_tenant and user_id = v_user and role = 'owner') then
    raise exception 'get_payment_instructions_audit: owner session required' using errcode = '42501';
  end if;
  return coalesce((select json_agg(json_build_object(
      'changedBy', a.changed_by, 'changedAt', a.changed_at,
      'oldValues', a.old_values, 'newValues', a.new_values) order by a.id desc)
    from tenant_payment_instructions_audit a where a.tenant_id = v_tenant), '[]'::json);
end $$;
