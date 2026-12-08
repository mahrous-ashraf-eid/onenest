-- الجولة الثالثة من التشديد (مراجعة مستقلة، r2probe/r2race2):
-- إعادة تقييم طوبولوجيا الأدوار: متغيرات الجلسة (GUC) لا تُوثّق سلطة دور مخترق —
-- أي دور يملك set_config. السلطة الحقيقية هي الدور المتصل نفسه (session_user):
--   wakeel_auth     = المصادقة فقط (users/sessions عبر دوال التحقق)
--   wakeel_app      = عمليات المستأجرين (لا سك رصيد، لا قرارات منصة)
--   wakeel_platform = قرارات المنصة (اعتماد الشحنات، التسوية، ضبط الحراس) — بيانات اعتماد مستقلة
-- كل دالة definer تتحقق من session_user صراحة؛ فحوص GUC تبقى سكة أمان للكود النزيه فقط
-- (موثقة كغير موثّقة للسلطة). سك الرصيد مقيد هيكليًا: دفعة واحدة لكل مصدر (ترييل/شحنة/استرداد).

-- 1) دور المنصة المستقل
do $$ begin
  if not exists (select from pg_roles where rolname = 'wakeel_platform') then
    create role wakeel_platform login nosuperuser nocreatedb nocreaterole;
  end if;
end $$;
grant usage on schema public to wakeel_platform;
grant select on all tables in schema public to wakeel_platform;
-- لكن لا هاشات كلمات سر حتى لقناة المنصة — قراءة بأعمدة مسماة فقط
revoke select on users from wakeel_platform;
grant select (id, email, name, is_platform_admin, must_change_password, created_at) on users to wakeel_platform;
grant insert, update on app_settings to wakeel_platform; -- ضبط الحراس عبر قناة المنصة فقط
-- مفاتيح عدم التكرار: التسوية عبر قناة المنصة تحجز مفتاح الاسترداد وتعلّم النتيجة
grant insert, update on idempotency_keys to wakeel_platform;
revoke all on app_settings from wakeel_app;
revoke all on app_settings from wakeel_auth;

-- دور التطبيق لم يعد يلمس طلبات الشحن: الطلب عبر request_topup (يفرض pending_review)
-- والقرار عبر decide_topup (دور المنصة) — لا إدراج "معتمد" مباشر ولا تحديث حالة
revoke insert, update, delete on topups from wakeel_app;

-- 2) سك الرصيد مقيد هيكليًا بالمصدر: دفعة واحدة لكل منشأ
alter table credit_batches add column if not exists source text;
update credit_batches set source = kind || ':' || id where source is null;
create unique index if not exists credit_batches_source_uq on credit_batches (source) where source is not null;

-- 3) سلطة session_user في دوال المصادقة القائمة
create or replace function login_user(p_email text, p_password text, p_token_hash text)
returns table(user_id text, must_change_password boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u users%rowtype;
  c_dummy constant text := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
begin
  if session_user <> 'wakeel_auth' then raise exception 'login_user: role not authorized'; end if;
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

create or replace function change_password(p_user_id text, p_current_password text, p_new_password text, p_token_hash text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u users%rowtype;
begin
  if session_user <> 'wakeel_auth' then raise exception 'change_password: role not authorized'; end if;
  select * into u from users where id = p_user_id;
  if not found then return false; end if;
  if crypt(coalesce(p_current_password, ''), u.password_hash) is distinct from u.password_hash then
    return false;
  end if;
  -- التغيير يكسر أي تفاف قديم: الهاش الجديد bcrypt صرف على كلمة السر نفسها
  update users set password_hash = crypt(p_new_password, gen_salt('bf')), must_change_password = false, legacy_salt = null
   where id = p_user_id;
  update sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
  return true;
end;
$$;

create or replace function revoke_session(p_token_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'revoke_session: role not authorized'; end if;
  update sessions set revoked_at = now() where token = p_token_hash and revoked_at is null;
end;
$$;

create or replace function revoke_all_sessions(p_user_id text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'revoke_all_sessions: role not authorized'; end if;
  update sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
end;
$$;

-- 4) التسجيل: كاسر تيار الإساءة يحوّل المنحة إلى مراجعة بشرية بدل حرمان التسجيل.
-- المزرعة تستهلك السقف فتتحول منحها لصفوف pending_review لا تُعتمد؛ المستخدم الحقيقي
-- يحصل على حسابه ونشاطه وجلسته فورًا وتُراجَع منحته من قناة المنصة (لا DoS على التسجيل).
create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text, p_token_hash text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_trial_points constant numeric := 20;
  c_trial_days constant int := 90;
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
  -- سقف المعدل: كاسر تيار مؤقت قابل للضبط (app_settings.trial_rate_cap) — ليس سياسة تجارية
  v_trial_rate_cap := coalesce((select value::int from app_settings where key = 'trial_rate_cap'), 60);
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  if (select count(*) from credit_batches where kind = 'trial' and created_at > now() - interval '1 hour') >= v_trial_rate_cap then
    -- الكاسر مُنطلق: لا دفعة تُسك؛ المنحة تُحال لمراجعة المنصة بدل حرمان التسجيل
    insert into topups (id, tenant_id, points, note, status)
      values (p_batch_id, p_tenant_id, c_trial_points, 'منحة trial محالة لكاسر تيار الإساءة — مراجعة يدوية', 'pending_review');
  else
    insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
      values (p_batch_id, p_tenant_id, c_trial_points, c_trial_points, 'trial', now() + make_interval(days => c_trial_days), 'trial:' || p_user_id);
  end if;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
end;
$$;

-- 5) دوال الرصيد بسلطة session_user وانتقالات ذرّية
create or replace function spend_credit(p_tenant_id text, p_batch_id text, p_amount numeric, p_action_key text, p_idem_key text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'spend_credit: role not authorized'; end if;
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

-- قيد الباقات ينتقل من الجدول إلى مسار الكتابة الوحيد المتاح للمتصلين:
-- الجدول يقبل أي مبلغ موجب (صفوف النظام كإحالة trial بقيمة 20)، وrequest_topup يفرض الباقات
alter table topups drop constraint if exists topups_points_check;
alter table topups add constraint topups_points_check check (points > 0);

-- طلب شحنة: الحالة pending_review قسرًا — لا "معتمد" من المتصل مهما كانت الحقول،
-- والنقاط من باقات المنصة المنشورة فقط
create or replace function request_topup(p_tenant_id text, p_points numeric, p_note text, p_topup_id text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_app' then raise exception 'request_topup: role not authorized'; end if;
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id then
    raise exception 'request_topup: tenant scope mismatch';
  end if;
  if p_points not in (500, 1000, 2000, 5000) then raise exception 'request_topup: unknown pack'; end if;
  insert into topups (id, tenant_id, points, note, status)
   values (p_topup_id, p_tenant_id, p_points, coalesce(p_note, ''), 'pending_review');
end;
$$;

-- قرار الشحنة + سك الدفعة ذريًا وفي خطوة واحدة: دور المنصة فقط، من صف مقفل معلق،
-- والنقاط من الصف نفسه، والمصدر الوحيد يمنع إعادة السك لنفس الشحنة
create or replace function decide_topup(p_topup_id text, p_decision text, p_decided_by text, p_batch_id text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t topups%rowtype;
begin
  if session_user <> 'wakeel_platform' then raise exception 'decide_topup: role not authorized'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception 'decide_topup: unknown decision'; end if;
  select * into t from topups where id = p_topup_id for update;
  if not found or t.status <> 'pending_review' then return false; end if;
  update topups set status = p_decision, decided_by = p_decided_by, decided_at = now() where id = p_topup_id;
  if p_decision = 'approved' then
    insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
     values (p_batch_id, t.tenant_id, t.points, t.points, 'topup', now() + interval '30 days', 'topup:' || p_topup_id);
  end if;
  return true;
end;
$$;

-- استرداد ذرّي بخطوة واحدة: قفل الصف + تحقق الحالة + سك الدفعة والقيد + الانتقال — كلها معًا.
-- التكرار يرجع null بلا أثر، والتزامن مع الإكمال يتسلسل على قفل الصف بفائز واحد.
create or replace function refund_operation(p_tenant_id text, p_key text, p_batch_id text, p_ledger_key text, p_resolved_by text)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o record;
begin
  if session_user not in ('wakeel_app', 'wakeel_platform') then raise exception 'refund_operation: role not authorized'; end if;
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
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'complete_operation: tenant scope mismatch';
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
  if current_setting('app.tenant_id', true) is distinct from p_tenant_id
     and current_setting('app.is_platform', true) is distinct from 'on' then
    raise exception 'suspend_operation: tenant scope mismatch';
  end if;
  update operations set status = 'failed_suspended', completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key and status = 'charged';
  return found;
end;
$$;

-- الدوال المستبدَلة تُسقط: لا مسار سك غير ذرّي يبقى قابلًا للاستدعاء
drop function if exists insert_topup_batch(text, text);
drop function if exists insert_refund_batch(text, text, text, text);
drop function if exists resolve_operation_refunded(text, text, text);

revoke all on function spend_credit(text, text, numeric, text, text) from public;
revoke all on function request_topup(text, numeric, text, text) from public;
revoke all on function decide_topup(text, text, text, text) from public;
revoke all on function refund_operation(text, text, text, text, text) from public;
revoke all on function complete_operation(text, text, jsonb) from public;
revoke all on function suspend_operation(text, text) from public;
grant execute on function spend_credit(text, text, numeric, text, text) to wakeel_app;
grant execute on function request_topup(text, numeric, text, text) to wakeel_app;
grant execute on function decide_topup(text, text, text, text) to wakeel_platform;
grant execute on function refund_operation(text, text, text, text, text) to wakeel_app;
grant execute on function refund_operation(text, text, text, text, text) to wakeel_platform;
grant execute on function complete_operation(text, text, jsonb) to wakeel_app;
grant execute on function suspend_operation(text, text) to wakeel_app;

-- 6) ترقية هاشات scrypt بلا نافذة استيلاء: لفّ الهاش القديم داخل bcrypt بقناة المالك
-- (crypt على سلسلة "ملح:هاش" نفسها — لا حاجة لكلمة السر الأصلية). الدخول يعيد حساب
-- scrypt في التطبيق ثم يمرره لـ login_user التي تتحقق bcrypt داخل القاعدة. لا توجد
-- أي دالة قابلة لاستدعاء دور المصادقة تعيد تعيين كلمة سر بلا تحقق — تُسقطان هنا.
alter table users add column if not exists legacy_salt text;
update users
   set legacy_salt = split_part(password_hash, ':', 1),
       password_hash = crypt(password_hash, gen_salt('bf'))
 where password_hash !~ '^\$2[aby]\$' and position(':' in password_hash) > 0;

drop function if exists legacy_password_hash(text);
drop function if exists upgrade_legacy_password(text, text, text);

-- يكشف الملح فقط (مادة غير سرية) للحسابات الملفوفة — لا هاش إطلاقًا
create or replace function login_wrap_salt(p_email text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'login_wrap_salt: role not authorized'; end if;
  return (select legacy_salt from users where email = lower(trim(p_email)) and legacy_salt is not null);
end;
$$;
revoke all on function login_wrap_salt(text) from public;
grant execute on function login_wrap_salt(text) to wakeel_auth;
