-- الجولة الثانية من تشديد الحدود (مراجعة مستقلة، n5probe):
-- N3: التحقق من كلمة السر داخل قاعدة البيانات (pgcrypto) — دور المصادقة لا يقرأ الهاشات،
--     ولا يسك جلسات ولا يغير كلمات سر إلا عبر دوال definer تتحقق من كلمة السر نفسها.
-- N5: دور التطبيق لا يدرج دفعات/قيودًا ولا يحدث حالة العمليات مباشرة — كلها دوال definer
--     تشتق المبالغ من صفوف مقفولة (لا مبلغ من المتصل إطلاقًا).
-- N2: سقف معدل لدفعات trial داخل قاعدة البيانات (حارس إساءة موثق، قيمة مبدئية).

create extension if not exists pgcrypto;

-- =========================================================================
-- N3 — حدود دور المصادقة
-- =========================================================================

-- دخول يتحقق داخل القاعدة ويسك الجلسة ذريًا: بلا تحقق لا جلسة، وبلا قراءة هاش من التطبيق.
create or replace function login_user(p_email text, p_password text, p_token_hash text)
returns table(user_id text, must_change_password boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u users%rowtype;
  -- هاش وهمي ثابت: تكلفة crypt متساوية لمستخدم غير موجود (لا كشف وجود بالتوقيت)
  c_dummy constant text := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
begin
  select * into u from users where email = lower(trim(p_email));
  if not found then
    perform crypt(coalesce(p_password, ''), c_dummy);
    return;
  end if;
  if crypt(coalesce(p_password, ''), u.password_hash) is distinct from u.password_hash then
    return;
  end if;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, u.id, now() + interval '7 days');
  return query select u.id, u.must_change_password;
end;
$$;

-- تغيير كلمة السر بمعرفة الحالية نصًا: التحقق crypt داخلي، إلغاء كل الجلسات، وسك جلسة جديدة — كلها معًا.
drop function if exists change_password(text, text, text);
create or replace function change_password(p_user_id text, p_current_password text, p_new_password text, p_token_hash text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u users%rowtype;
begin
  select * into u from users where id = p_user_id;
  if not found then return false; end if;
  if crypt(coalesce(p_current_password, ''), u.password_hash) is distinct from u.password_hash then
    return false;
  end if;
  update users set password_hash = crypt(p_new_password, gen_salt('bf')), must_change_password = false
   where id = p_user_id;
  update sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
  return true;
end;
$$;

create or replace function revoke_session(p_token_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update sessions set revoked_at = now() where token = p_token_hash and revoked_at is null;
end;
$$;

create or replace function revoke_all_sessions(p_user_id text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
end;
$$;

-- complete_signup: تستقبل هاش أول جلسة + سقف معدل trial (N2)
drop function if exists complete_signup(text, text, text, text[], text);
create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text, p_token_hash text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_trial_points constant numeric := 20;
  c_trial_days constant int := 90;
  c_trial_rate_cap constant int := 60; -- حارس إساءة مبدئي: 60 منحة/ساعة على مستوى القاعدة (موثق في README)
begin
  if not exists (select 1 from users where id = p_user_id and created_at > now() - interval '10 minutes') then
    raise exception 'complete_signup: user must be freshly created within the signup transaction';
  end if;
  if exists (select 1 from memberships where user_id = p_user_id) then
    raise exception 'complete_signup: trial grant already used (user has an existing membership)';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'complete_signup: trial batch already exists for tenant';
  end if;
  -- سقف المعدل: تسريب اعتماد المصادقة لا يحوّل المنح إلى سك غير محدود
  if (select count(*) from credit_batches where kind = 'trial' and created_at > now() - interval '1 hour') >= c_trial_rate_cap then
    raise exception 'complete_signup: trial grant rate limit exceeded (abuse guard)';
  end if;
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at)
    values (p_batch_id, p_tenant_id, c_trial_points, c_trial_points, 'trial', now() + make_interval(days => c_trial_days));
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
end;
$$;

-- دور المصادقة: لا قراءة لهاشات كلمات السر، ولا كتابة مباشرة على الجلسات إطلاقًا
revoke select on users from wakeel_auth;
grant select (id, email, name, is_platform_admin, must_change_password, created_at) on users to wakeel_auth;
revoke insert, update, delete on sessions from wakeel_auth;

revoke all on function login_user(text, text, text) from public;
revoke all on function change_password(text, text, text, text) from public;
revoke all on function revoke_session(text) from public;
revoke all on function revoke_all_sessions(text) from public;
revoke all on function complete_signup(text, text, text, text[], text, text) from public;
grant execute on function login_user(text, text, text) to wakeel_auth;
grant execute on function change_password(text, text, text, text) to wakeel_auth;
grant execute on function revoke_session(text) to wakeel_auth;
grant execute on function revoke_all_sessions(text) to wakeel_auth;
grant execute on function complete_signup(text, text, text, text[], text, text) to wakeel_auth;

-- =========================================================================
-- N5 — حدود دور التطبيق: كل حركة رصيد/حالة عبر دوال مشتقة
-- =========================================================================

-- خصم + قيد دفتري ذريًا: نقصان فقط، بمبلغ موجب، وداخل نطاق المستأجر
create or replace function spend_credit(p_tenant_id text, p_batch_id text, p_amount numeric, p_action_key text, p_idem_key text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'spend_credit: tenant scope mismatch';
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

-- دفعة شحنة: النقاط والمستأجر من صف الشحنة المعتمدة نفسها — لا مبلغ من المتصل
create or replace function insert_topup_batch(p_topup_id text, p_batch_id text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t topups%rowtype;
begin
  if current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'insert_topup_batch: platform context required';
  end if;
  select * into t from topups where id = p_topup_id and status = 'approved';
  if not found then raise exception 'insert_topup_batch: approved topup not found'; end if;
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at)
   values (p_batch_id, t.tenant_id, t.points, t.points, 'topup', now() + interval '30 days');
end;
$$;

-- دفعة استرداد + قيدها: المبلغ من صف العملية المقفل — لا مبلغ من المتصل
create or replace function insert_refund_batch(p_tenant_id text, p_operation_key text, p_batch_id text, p_ledger_key text)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o record;
begin
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'insert_refund_batch: tenant scope mismatch';
  end if;
  select kind, charged_points into o from operations
   where tenant_id = p_tenant_id and idempotency_key = p_operation_key for update;
  if not found then raise exception 'insert_refund_batch: operation not found'; end if;
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at)
   values (p_batch_id, p_tenant_id, o.charged_points, o.charged_points, 'refund', now() + interval '30 days');
  insert into ledger_entries (tenant_id, batch_id, action_key, points, idempotency_key)
   values (p_tenant_id, p_batch_id, 'refund:' || o.kind, -o.charged_points, p_ledger_key);
  return o.charged_points;
end;
$$;

-- انتقالات حالة العمليات محروسة الاتجاه — لا UPDATE مباشر لدور التطبيق
create or replace function complete_operation(p_tenant_id text, p_key text, p_result jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'complete_operation: tenant scope mismatch';
  end if;
  update operations set status = 'completed', result = p_result, completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status = 'charged';
  return found;
end;
$$;

create or replace function resolve_operation_refunded(p_tenant_id text, p_key text, p_resolved_by text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'resolve_operation_refunded: tenant scope mismatch';
  end if;
  update operations set status = 'failed_refunded', resolved_by = p_resolved_by, completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status in ('charged', 'failed_suspended');
  return found;
end;
$$;

create or replace function suspend_operation(p_tenant_id text, p_key text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'suspend_operation: tenant scope mismatch';
  end if;
  update operations set status = 'failed_suspended', completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status = 'charged';
  return found;
end;
$$;

-- دور التطبيق لا يكتب على جداول الرصيد إطلاقًا: لا سك دفعات، لا رفع remaining/points/expires،
-- لا تعديل/حذف قيود دفترية، ولا تحديث حالة العمليات — كلها عبر الدوال المشتقة أعلاه.
revoke insert, update on credit_batches from wakeel_app;
revoke insert, update, delete on ledger_entries from wakeel_app;
revoke update, delete on operations from wakeel_app;

revoke all on function spend_credit(text, text, numeric, text, text) from public;
revoke all on function insert_topup_batch(text, text) from public;
revoke all on function insert_refund_batch(text, text, text, text) from public;
revoke all on function complete_operation(text, text, jsonb) from public;
revoke all on function resolve_operation_refunded(text, text, text) from public;
revoke all on function suspend_operation(text, text) from public;
grant execute on function spend_credit(text, text, numeric, text, text) to wakeel_app;
grant execute on function insert_topup_batch(text, text) to wakeel_app;
grant execute on function insert_refund_batch(text, text, text, text) to wakeel_app;
grant execute on function complete_operation(text, text, jsonb) to wakeel_app;
grant execute on function resolve_operation_refunded(text, text, text) to wakeel_app;
grant execute on function suspend_operation(text, text) to wakeel_app;
