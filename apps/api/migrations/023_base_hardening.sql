-- تشديد قاعدي بناءً على نتائج المراجعة الأمنية المستقلة (N2، N3، N5):
-- N2: complete_signup بثوابت منحة مفروضة داخل الدالة (لا نقاط/مدة من المتصل)،
--     ومنحة تجريبية واحدة لكل مستخدم، وحساب طازج أُنشئ ضمن معاملة التسجيل نفسها.
-- N3: تغيير كلمة السر عبر دالة security definer تتحقق من تطابق الهاش الحالي قبل الكتابة،
--     وسحب UPDATE المباشر على (password_hash, must_change_password) من دور المصادقة.
-- N5: مشغّل يمنع زيادة remaining عبر UPDATE (الرصيد الجديد يأتي بدفعة جديدة فقط)،
--     وسحب DELETE على credit_batches من دور التطبيق.

-- N2 -----------------------------------------------------------------------
drop function if exists complete_signup(text, text, text, text[], text, numeric, int);

create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  -- ثوابت المنحة مفروضة في قاعدة البيانات (مرآة TRIAL_GRANT في config.mjs) — المتصل لا يملك تغييرها
  c_trial_points constant numeric := 20;
  c_trial_days constant int := 90;
begin
  -- حساب طازج أُنشئ ضمن معاملة التسجيل نفسها فقط — يمنع إعادة استخدام حساب قائم للمنح
  if not exists (select 1 from users where id = p_user_id and created_at > now() - interval '10 minutes') then
    raise exception 'complete_signup: user must be freshly created within the signup transaction';
  end if;
  -- منحة تجريبية واحدة لكل مستخدم: أي عضوية سابقة تعني أن المنحة صُرفت بالفعل
  if exists (select 1 from memberships where user_id = p_user_id) then
    raise exception 'complete_signup: trial grant already used (user has an existing membership)';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'complete_signup: trial batch already exists for tenant';
  end if;
  -- سياق منصة داخل الدالة: الجداول مفروضة عليها RLS قسري
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at)
    values (p_batch_id, p_tenant_id, c_trial_points, c_trial_points, 'trial', now() + make_interval(days => c_trial_days));
end;
$$;

revoke all on function complete_signup(text, text, text, text[], text) from public;
grant execute on function complete_signup(text, text, text, text[], text) to wakeel_auth;

-- N3 -----------------------------------------------------------------------
-- الكتابة على كلمة السر فقط بعد إثبات معرفة الهاش الحالي، وبلا منح UPDATE مباشر للدور.
-- حد تصميمي موثق في README: دور المصادقة يقرأ password_hash للتحقق (scrypt في طبقة التطبيق)،
-- فتسريب اعتماده مع كسر الهاش دون اتصال يظل ممكنًا — التخفيف بتدوير الاعتماد وأسرار البيئة.
create or replace function change_password(p_user_id text, p_current_hash text, p_new_hash text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update users set password_hash = p_new_hash, must_change_password = false
   where id = p_user_id and password_hash = p_current_hash;
  return found;
end;
$$;

revoke all on function change_password(text, text, text) from public;
grant execute on function change_password(text, text, text) to wakeel_auth;
revoke update (password_hash, must_change_password) on users from wakeel_auth;

-- N5 -----------------------------------------------------------------------
-- remaining لا يزيد أبدًا عبر UPDATE: الرصيد الجديد يأتي بدفعة جديدة (شحنة/استرداد/منحة)
-- وليس بتضخيم صف قائم. الخصم (نقصان) يبقى مسموحًا لمسار deduct.
create or replace function credit_batches_no_inflate() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.remaining > old.remaining then
    raise exception 'credit_batches.remaining may never increase via UPDATE; credit arrives as a new batch';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_credit_batches_no_inflate on credit_batches;
create trigger trg_credit_batches_no_inflate before update on credit_batches
  for each row execute function credit_batches_no_inflate();

revoke delete on credit_batches from wakeel_app;
