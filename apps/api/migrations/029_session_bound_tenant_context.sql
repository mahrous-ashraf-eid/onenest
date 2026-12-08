-- الجولة الخامسة (r4probe): التوقيع الساكن للمستأجر وحده كان قابلًا لإعادة التشغيل بلا جلسة،
-- وينجو من إلغاء الجلسة وإزالة العضوية، ولم يكن مربوطًا بالمستخدم — فسلّسل المهاجم
-- توقيع نشاطه مع user_id مزوّر ليزرع عضوية في نشاط الضحية ثم يصدر توقيعًا حقيقيًا لها.
-- التصحيح: التوقيع = hmac(session_hash || ':' || tenant_id) — مربوط بالجلسة الحية والمستخدم،
-- والصلاحية تُعاد قراءتها من القاعدة عند كل استخدام: جلسة ملغاة أو عضوية مزالة تُبطله فورًا.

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
  return encode(hmac(p_session_hash || ':' || p_tenant_id, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_tenant_context(text, text) from public;
grant execute on function issue_tenant_context(text, text) to wakeel_auth;

-- جلسة حية مربوطة بهوية GUC: app.user_id لا يُصدَّق إلا إذا طابق مستخدم جلسة app.session_hash الحية
create or replace function session_user_valid() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  u text;
begin
  select user_id into u from sessions
   where token = current_setting('app.session_hash', true) and revoked_at is null and expires_at > now();
  return u is not null and u = current_setting('app.user_id', true);
end;
$$;
revoke all on function session_user_valid() from public;
grant execute on function session_user_valid() to wakeel_app, wakeel_auth, wakeel_platform;

create or replace function tenant_ctx_valid() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  s text;
  u text;
begin
  if not session_user_valid() then return false; end if;
  select user_id into u from sessions
   where token = current_setting('app.session_hash', true) and revoked_at is null and expires_at > now();
  if not exists (select 1 from memberships
      where tenant_id = current_setting('app.tenant_id', true) and user_id = u) then
    return false;
  end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return current_setting('app.tenant_sig', true) is not null
     and current_setting('app.tenant_sig', true) =
         encode(hmac(current_setting('app.session_hash', true) || ':' ||
                     current_setting('app.tenant_id', true), s, 'sha256'), 'hex');
end;
$$;
revoke all on function tenant_ctx_valid() from public;
grant execute on function tenant_ctx_valid() to wakeel_app, wakeel_auth, wakeel_platform;

-- سياسات: اكتشاف كل جدول بعمود tenant_id (لا قائمة ثابتة تنسى جدولًا)
do $$
declare
  t text;
  pol record;
begin
  for t in select distinct table_name from information_schema.columns
           where table_schema = 'public' and column_name = 'tenant_id'
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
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
  end loop;
end $$;

-- tenants/memberships: قراءة الهوية تتطلب جلسة حية مربوطة بمستخدم GUC (لا user_id مزوّر)
drop policy if exists tenants_sel on tenants;
create policy tenants_sel on tenants for select using (
  current_user in ('wakeel', 'wakeel_platform')
  or (is_tenant_member(id, current_setting('app.user_id', true)) and session_user_valid())
);
drop policy if exists tenants_ins on tenants;
create policy tenants_ins on tenants for insert with check (
  current_user in ('wakeel', 'wakeel_platform')
);
drop policy if exists memberships_sel on memberships;
create policy memberships_sel on memberships for select using (
  current_user in ('wakeel', 'wakeel_platform')
  or (user_id = current_setting('app.user_id', true) and session_user_valid())
  or (is_tenant_member(tenant_id, current_setting('app.user_id', true)) and tenant_ctx_valid())
);
drop policy if exists memberships_write on memberships;
-- الكتابة مربوطة بنطاق التوقيع نفسه: tenant_id الصف = المستأجر الموقّع، والهوية من الجلسة
create policy memberships_write on memberships for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true)
      and is_tenant_owner(tenant_id, current_setting('app.user_id', true))
      and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true)
      and is_tenant_owner(tenant_id, current_setting('app.user_id', true))
      and tenant_ctx_valid())
);
