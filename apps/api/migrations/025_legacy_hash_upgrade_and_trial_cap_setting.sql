-- مسار الترقية الانتقالي لهاشات scrypt القديمة + جعل سقف trial قابلًا للضبط.
--
-- 1) الترقية الانتقالية (مؤقتة بغروب معلن): قواعد موجودة قبل 024 تحمل هاشات scrypt
--    بصيغة "ملح:ست عشري"، وpgcrypto لا يحسب scrypt. بلا مسار ترقية تتقطع هذه الحسابات.
--    الحل: الدالة legacy_password_hash تكشف الهاش فقط عندما يكون بصيغة قديمة (غير bcrypt)،
--    والتطبيق يتحقق من scrypt في الذاكرة، ثم upgrade_legacy_password تعيد الهاش إلى bcrypt
--    وتلغي الجلسات وتسك جلسة — فلا يبقى scrypt في القاعدة بعد أول دخول ناجح.
--    حدّان مقصودان للمخاطرة أثناء النافذة الانتقالية:
--      - لا كشف إطلاقًا لهاشات bcrypt (التنسيق $2a$/$2b$/$2y$) عبر legacy_password_hash.
--      - upgrade_legacy_password ترفض أي حساب بهاش bcrypt — لا إعادة تعيين بلا تحقق
--        إلا لحساب قديم الصيغة فقط، وهو المقصود ترقيته أصلًا.
--    الغروب: بعد تأكد أن count(*) من users حيث password_hash لا يطابق '^\$2[aby]\$' = 0
--    يُسقط هذان الدالتان ومسار الترقية من التطبيق (موثق في docs/hardening-round2.md).
--
-- 2) سقف trial أصبح قابلًا للضبط عبر app_settings (كتابة لدور المالك فقط):
--    حارس إساءة مؤقت بقيمة مبدئية 60/ساعة — ليس سياسة تجارية معتمدة.

create table if not exists app_settings (
  key text primary key,
  value text not null
);
insert into app_settings (key, value) values ('trial_rate_cap', '60')
on conflict (key) do nothing;
-- لا منح لأي دور تطبيقي: القراءة تحدث داخل دوال definer (بصلاحية المالك)،
-- والكتابة عبر دور الترحيلات/التشغيل المباشر فقط.

create or replace function legacy_password_hash(p_email text)
returns table(user_id text, hash text)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query select u.id, u.password_hash from users u
   where u.email = lower(trim(p_email))
     and u.password_hash !~ '^\$2[aby]\$';
end;
$$;

create or replace function upgrade_legacy_password(p_user_id text, p_new_password text, p_token_hash text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u users%rowtype;
begin
  select * into u from users where id = p_user_id;
  if not found then return false; end if;
  if u.password_hash ~ '^\$2[aby]\$' then return false; end if;
  update users set password_hash = crypt(p_new_password, gen_salt('bf')) where id = p_user_id;
  update sessions set revoked_at = now() where user_id = p_user_id and revoked_at is null;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
  return true;
end;
$$;

revoke all on function legacy_password_hash(text) from public;
revoke all on function upgrade_legacy_password(text, text, text) from public;
grant execute on function legacy_password_hash(text) to wakeel_auth;
grant execute on function upgrade_legacy_password(text, text, text) to wakeel_auth;

-- complete_signup يقرأ السقف من app_settings (افتراضي 60 عند غياب الصف)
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
  if not exists (select 1 from users where id = p_user_id and created_at > now() - interval '10 minutes') then
    raise exception 'complete_signup: user must be freshly created within the signup transaction';
  end if;
  if exists (select 1 from memberships where user_id = p_user_id) then
    raise exception 'complete_signup: trial grant already used (user has an existing membership)';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'complete_signup: trial batch already exists for tenant';
  end if;
  -- سقف المعدل: حارس إساءة مؤقت قابل للضبط (app_settings.trial_rate_cap) — ليس سياسة تجارية
  v_trial_rate_cap := coalesce((select value::int from app_settings where key = 'trial_rate_cap'), 60);
  if (select count(*) from credit_batches where kind = 'trial' and created_at > now() - interval '1 hour') >= v_trial_rate_cap then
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
