-- تشديد الامتيازات ودورة حياة العمليات:
-- 1) الدفتر إلحاقي فقط لدور التشغيل — لا تعديل ولا حذف لقيود مالية.
-- 2) دور التطبيق لا يقرأ جدول الهوية إطلاقًا (كل قراءة users عبر wakeel_auth).
-- 3) إنشاء النشاط التجريبي عبر دالة ضيقة security definer بثوابت مفروضة
--    (دور owner ثابت، سقف نقاط تجريبية، دفعة تجريبية واحدة لكل مستأجر)
--    بدل منح إدراج مباشر على tenants/memberships/credit_batches لدور المصادقة.
-- 4) عمليات الفوترة: مهلة إيجار (lease) تميّز العمل الجارِي البطيء عن الانقطاع،
--    وعمود resolved_by يوثق من سوّى العملية.

revoke update, delete on ledger_entries from wakeel_app;
revoke select on users from wakeel_app;

alter table operations add column if not exists lease_expires_at timestamptz;
alter table operations add column if not exists resolved_by text;

create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text, p_trial_points numeric, p_trial_days int
) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- ثوابت مفروضة في قاعدة البيانات لا في كود التطبيق:
  if p_trial_points is null or p_trial_points <= 0 or p_trial_points > 100 then
    raise exception 'trial points out of allowed bound (0,100]';
  end if;
  if p_trial_days is null or p_trial_days <= 0 or p_trial_days > 365 then
    raise exception 'trial days out of allowed bound (0,365]';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'trial batch already exists for tenant';
  end if;
  -- سياق منصة داخل الدالة: الجداول مفروضة عليها RLS قسري
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at)
    values (p_batch_id, p_tenant_id, p_trial_points, p_trial_points, 'trial', now() + make_interval(days => p_trial_days));
end;
$$;

revoke insert on tenants, memberships, credit_batches from wakeel_auth;
revoke all on function complete_signup(text, text, text, text[], text, numeric, int) from public;
grant execute on function complete_signup(text, text, text, text[], text, numeric, int) to wakeel_auth;

-- تدفق تغيير كلمة السر عند التوفير: حساب مُوفَّر يجب أن يغيّر كلمته عند أول دخول
alter table users add column if not exists must_change_password boolean not null default false;
grant update (password_hash, must_change_password) on users to wakeel_auth;
