-- 048: محوّل ويبهوك واتساب الأعمال (Meta) — إعداد قناة لكل مالك + هوية متسوّق موثوقة.
-- المصادقة على المدخل العمومي توقيع X-Hub-Signature-256 (HMAC بسرّ التطبيق)، لا مفتاح قناة.
-- السرّ لا يخرج من القاعدة إطلاقًا: ضبطه بدالة مالك بجلسة موقعة (نمط 046)، وقراءته
-- لدالة التحقق فقط عبر دور wakeel_auth — لا مسار API يعيده.
-- هوية المتسوّق = wa_id من حمولة المنصة الموقعة: تُخزن على المحادثة (external_participant)
-- والرسالة (external_sender) — هذا هو عمق الهوية الذي كان معلّقًا منذ 045.

create table if not exists channel_meta_config (
  channel_id text primary key references tenant_channels(id) on delete cascade,
  phone_number_id text not null,
  verify_token text not null,
  app_secret text not null,
  updated_at timestamptz not null default now()
);
revoke all on channel_meta_config from public;

-- ضبط الإعداد: مالك بجلسة موقعة حيّة، والقناة ملك مستأجره ونشطة
create or replace function set_channel_meta_config(
  p_channel_id text, p_phone_number_id text, p_verify_token text, p_app_secret text
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'set_channel_meta_config: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'set_channel_meta_config: owner session required' using errcode = '42501';
  end if;
  if not exists (select 1 from tenant_channels where id = p_channel_id and tenant_id = v_tenant and status = 'active') then
    return json_build_object('error', 'قناة غير موجودة');
  end if;
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{5,20}$' then
    return json_build_object('error', 'معرّف رقم الهاتف من Meta أرقام فقط');
  end if;
  if p_verify_token is null or length(p_verify_token) < 16 or length(p_verify_token) > 200 then
    return json_build_object('error', 'رمز التحقق 16 حرفًا على الأقل');
  end if;
  if p_app_secret is null or length(p_app_secret) < 16 or length(p_app_secret) > 200 then
    return json_build_object('error', 'سرّ التطبيق 16 حرفًا على الأقل');
  end if;
  insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret)
  values (p_channel_id, p_phone_number_id, p_verify_token, p_app_secret)
  on conflict (channel_id) do update
    set phone_number_id = excluded.phone_number_id, verify_token = excluded.verify_token,
        app_secret = excluded.app_secret, updated_at = now();
  return json_build_object('ok', true);
end $$;
revoke all on function set_channel_meta_config(text, text, text, text) from public;
grant execute on function set_channel_meta_config(text, text, text, text) to wakeel_app;

-- قراءة الإعداد للتحقق من التوقيع على المدخل العمومي: دور wakeel_auth فقط
create or replace function get_channel_meta_config(p_channel_id text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'get_channel_meta_config: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  return (select json_build_object('phoneNumberId', mc.phone_number_id, 'verifyToken', mc.verify_token, 'appSecret', mc.app_secret)
            from channel_meta_config mc join tenant_channels ch on ch.id = mc.channel_id
           where mc.channel_id = p_channel_id and ch.status = 'active');
end $$;
revoke all on function get_channel_meta_config(text) from public;
grant execute on function get_channel_meta_config(text) to wakeel_auth;

-- سياق قناة لحدث واتساب: يُصدر بعد تحقق التوقيع في التطبيق — نفس شكل سياق القناة (037)
create or replace function issue_meta_channel_context(p_channel_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_meta_channel_context: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  select ch.tenant_id into t from tenant_channels ch join channel_meta_config mc on mc.channel_id = ch.id
   where ch.id = p_channel_id and ch.status = 'active';
  if not found then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end $$;
revoke all on function issue_meta_channel_context(text) from public;
grant execute on function issue_meta_channel_context(text) to wakeel_auth;

-- هوية المتسوّق الموثوقة على المحادثة والرسالة
alter table conversations add column if not exists external_participant text;
create unique index if not exists conversations_channel_participant
  on conversations (channel_id, external_participant) where external_participant is not null;
alter table inbox_messages add column if not exists external_sender text;
