-- الجولة الرابعة: عزل سلطة المستأجر بتوقيع غير قابل للتزوير.
-- الملاحظة المرفوض قبولها: دور تطبيق مخترق كان يستنزف رصيد مستأجر آخر بضبط GUC بنفسه.
-- الحل: سياسات RLS لم تعد تثق بـ app.tenant_id مجردًا ولا بـ is_platform من المتصل،
-- بل تتطلب توقيع HMAC للمستأجر يُصدر فقط بعد تحقق من جلسة المستخدم وعضويته
-- (issue_tenant_context بدور المصادقة)، ويُحفظ سره في جدول بلا أي منح لأدوار التشغيل.
-- اتصال مباشر باعتماد wakeel_app مُسرب: لا جلسة مستخدم ⇒ لا توقيع ⇒ كل الجداول
-- المستأجرة فارغة/مرفوضة. دور المنصة والمالك يدخلان بشرط الدور (current_user) لا GUC.

-- 1) سر التوقيع: بلا منح إطلاقًا — تقرأه الدوال المملوكة فقط (definer)
create table if not exists db_secrets (
  key text primary key,
  value text not null
);
insert into db_secrets (key, value)
select 'tenant_ctx', encode(gen_random_bytes(32), 'hex')
where not exists (select 1 from db_secrets where key = 'tenant_ctx');
revoke all on db_secrets from public;

-- 2) تحقق السياسات: هل سياق المستأجر الحالي موقّع؟
create or replace function tenant_ctx_valid() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s text;
begin
  select value into s from db_secrets where key = 'tenant_ctx';
  return current_setting('app.tenant_id', true) is not null
     and current_setting('app.tenant_sig', true) is not null
     and current_setting('app.tenant_sig', true) =
         encode(hmac(current_setting('app.tenant_id', true), s, 'sha256'), 'hex');
end;
$$;
revoke all on function tenant_ctx_valid() from public;
grant execute on function tenant_ctx_valid() to wakeel_app, wakeel_auth, wakeel_platform;

-- 3) الإصدار: جلسة صالحة + عضوية حقيقية ⇒ توقيع. لا يملك دور التطبيق استدعاءه إطلاقًا.
create or replace function issue_tenant_context(p_session_hash text, p_tenant_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_tenant_context: role not authorized'; end if;
  perform set_config('app.is_platform', 'on', true);
  select user_id into u from sessions where token = p_session_hash and revoked_at is null and expires_at > now();
  if not found then return null; end if;
  if not exists (select 1 from memberships where tenant_id = p_tenant_id and user_id = u) then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return encode(hmac(p_tenant_id, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_tenant_context(text, text) from public;
grant execute on function issue_tenant_context(text, text) to wakeel_auth;

-- 4) إعادة كتابة سياسات الجداول المستأجرة: دور مالك/منصة، أو نطاق موقّع.
--    لا شرط is_platform=on من المتصل بعد الآن.
do $$
declare
  t text;
  pol record;
  tenant_tables text[] := array[
    'credit_batches', 'ledger_entries', 'topups', 'idempotency_keys', 'operations',
    'products', 'orders', 'conversations', 'inbox_messages',
    'content_plans', 'plan_items', 'automation_rules', 'automation_fires',
    'sf_catalog', 'sf_orders', 'sf_outbox', 'sf_message_sink'
  ];
begin
  foreach t in array tenant_tables loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('alter table public.%I force row level security', t);
      -- إسقاط كل السياسات القديمة مهما كانت أسماؤها (ledger_all/batches_all/idem_all/tenant_scope...)
      for pol in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
        execute format('drop policy if exists %I on public.%I', pol.policyname, t);
      end loop;
      execute format(
        'create policy tenant_signed on public.%I for all using (
           current_user in (''wakeel'', ''wakeel_platform'')
           or (tenant_id = current_setting(''app.tenant_id'', true) and tenant_ctx_valid())
         ) with check (
           current_user in (''wakeel'', ''wakeel_platform'')
           or (tenant_id = current_setting(''app.tenant_id'', true) and tenant_ctx_valid())
         )', t);
    end if;
  end loop;
end $$;

-- tenants: القراءة بعضوية (أسماء الأنشطة فقط — لا أرصدة)، والكتابة للمالك/المنصة
drop policy if exists tenants_sel on tenants;
create policy tenants_sel on tenants for select using (
  current_user in ('wakeel', 'wakeel_platform')
  or is_tenant_member(id, current_setting('app.user_id', true))
);
drop policy if exists tenants_ins on tenants;
create policy tenants_ins on tenants for insert with check (
  current_user in ('wakeel', 'wakeel_platform')
);

-- memberships: قراءة عضوياتي (قبل التوقيع، لسرد أنشطتي) + أعضاء نشاط موقّع؛
-- الكتابة للمالك/المنصة أو مالك النشاط ضمن نطاق موقّع
drop policy if exists memberships_sel on memberships;
create policy memberships_sel on memberships for select using (
  current_user in ('wakeel', 'wakeel_platform')
  or user_id = current_setting('app.user_id', true)
  or (is_tenant_member(tenant_id, current_setting('app.user_id', true)) and tenant_ctx_valid())
);
drop policy if exists memberships_write on memberships;
create policy memberships_write on memberships for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (is_tenant_owner(tenant_id, current_setting('app.user_id', true)) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (is_tenant_owner(tenant_id, current_setting('app.user_id', true)) and tenant_ctx_valid())
);

-- 5) دوال الرصيد/العمليات: سياق GUC لم يعد يكفي — دور التطبيق يحتاج توقيعًا صالحًا
--    للمستأجر نفسه (r3probe: صرف رصيد ضحية/إبطال عمليته/سبام شحنات عبر GUC مزوّر).
--    التوقيع لا يُصدر إلا لجلسة حقيقية بعضوية متحققة، فاتصال app مباشر بلا جلسة يفشل هنا.
create or replace function spend_credit(p_tenant_id text, p_batch_id text, p_amount numeric, p_action_key text, p_idem_key text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'spend_credit: role not authorized'; end if;
  if not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'spend_credit: tenant context not signed';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'spend_credit: amount must be positive';
  end if;
  update credit_batches set remaining = remaining - p_amount
   where id = p_batch_id and tenant_id = p_tenant_id and remaining >= p_amount;
  if not found then raise exception 'spend_credit: insufficient batch remaining'; end if;
  insert into ledger_entries (tenant_id, batch_id, action_key, points, idempotency_key)
   values (p_tenant_id, p_batch_id, p_action_key, p_amount, p_idem_key);
end;
$$;

create or replace function request_topup(p_tenant_id text, p_points numeric, p_note text, p_topup_id text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'request_topup: role not authorized'; end if;
  if not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'request_topup: tenant context not signed';
  end if;
  if p_points not in (500, 1000, 2000, 5000) then raise exception 'request_topup: unknown pack'; end if;
  insert into topups (id, tenant_id, points, note, status)
   values (p_topup_id, p_tenant_id, p_points, coalesce(p_note, ''), 'pending_review');
end;
$$;

create or replace function refund_operation(p_tenant_id text, p_key text, p_batch_id text, p_ledger_key text, p_resolved_by text)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o record;
begin
  if session_user not in ('wakeel_app', 'wakeel_platform') then raise exception 'refund_operation: role not authorized'; end if;
  if session_user = 'wakeel_app'
     and not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'refund_operation: tenant context not signed';
  end if;
  select kind, charged_points, status into o from operations
   where tenant_id = p_tenant_id and idempotency_key = p_key for update;
  if not found then return null; end if;
  if o.status not in ('charged', 'failed_suspended') then return null; end if;
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
   values (p_batch_id, p_tenant_id, o.charged_points, o.charged_points, 'refund', now() + interval '30 days', 'refund:' || p_key);
  insert into ledger_entries (tenant_id, batch_id, action_key, points, idempotency_key)
   values (p_tenant_id, p_batch_id, 'refund:' || o.kind, -o.charged_points, p_ledger_key);
  update operations set status = 'failed_refunded', resolved_by = p_resolved_by, completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key;
  return o.charged_points;
end;
$$;

create or replace function complete_operation(p_tenant_id text, p_key text, p_result jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'complete_operation: role not authorized'; end if;
  if not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'complete_operation: tenant context not signed';
  end if;
  update operations set status = 'completed', result = p_result, completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status = 'charged';
  return found;
end;
$$;

create or replace function suspend_operation(p_tenant_id text, p_key text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'suspend_operation: role not authorized'; end if;
  if not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'suspend_operation: tenant context not signed';
  end if;
  update operations set status = 'failed_suspended', completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status = 'charged';
  return found;
end;
$$;

-- 6) نمو صف المراجعة من الزراعة محدود هيكليًا: الكاسر يحيل المنحة للمراجعة ما دام الصف
--    تحت سقفه؛ فوقه يكمل التسجيل بلا منحة (لا حرمان تسجيل، ولا نمو بلا حدود للصف).
create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text, p_token_hash text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_trial_points constant numeric := 20;
  c_trial_days constant int := 90;
  c_review_queue_cap constant int := 500;
  v_trial_rate_cap int;
begin
  if session_user <> 'wakeel_auth' then raise exception 'complete_signup: role not authorized'; end if;
  if not exists (select 1 from users where id = p_user_id and created_at > now() - interval '10 minutes') then
    raise exception 'complete_signup: user must be freshly created within the signup transaction';
  end if;
  if exists (select 1 from memberships where user_id = p_user_id) then
    raise exception 'complete_signup: trial grant already used (user has an existing membership)';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'complete_signup: trial batch already exists for tenant';
  end if;
  v_trial_rate_cap := coalesce((select value::int from app_settings where key = 'trial_rate_cap'), 60);
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  if (select count(*) from credit_batches where kind = 'trial' and created_at > now() - interval '1 hour') >= v_trial_rate_cap then
    if (select count(*) from topups where status = 'pending_review') < c_review_queue_cap then
      insert into topups (id, tenant_id, points, note, status)
        values (p_batch_id, p_tenant_id, c_trial_points, 'منحة trial محالة لكاسر تيار الإساءة — مراجعة يدوية', 'pending_review');
    end if;
  else
    insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
      values (p_batch_id, p_tenant_id, c_trial_points, c_trial_points, 'trial', now() + make_interval(days => c_trial_days), 'trial:' || p_user_id);
  end if;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
end;
$$;

revoke all on function issue_tenant_context(text, text) from public;
grant execute on function issue_tenant_context(text, text) to wakeel_auth;
