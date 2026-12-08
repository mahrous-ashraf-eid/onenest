-- 098: صندوق وارد ويبهوك المتاجر (P5) — مزامنة محايدة عن المنصة.
-- المصادقة على المدخل العمومي HMAC-SHA256 على الجسم الخام بسرّ الويبهوك الخاص
-- بالاتصال (نمط 048): لا مفتاح قناة ولا جلسة. السرّ لا يخرج من القاعدة:
-- ضبطه بدالة مالك بجلسة موقعة، وقراءته لدالة التحقق عبر wakeel_auth فقط.
-- التخزين متين قبل أي تفسير: كل حدث موقَّع يُسجَّل بحكمه (applied/duplicate/
-- quarantined) وحمولته الخام مُهشّاة؛ الأحداث غير المطابقة تُحجَز ولا تُطبَّق.
-- قناة المتجر متميزة عن قناة Meta: لا يحمل الاتصال الواحد إعدادين (store/meta).

alter table tenant_channels drop constraint if exists tenant_channels_kind_check;
alter table tenant_channels add constraint tenant_channels_kind_check
  check (kind in ('webhook-inbound', 'store-webhook'));

create table if not exists store_connection_config (
  channel_id text primary key references tenant_channels(id) on delete cascade,
  platform text not null,
  store_id text not null,
  webhook_secret text not null,
  updated_at timestamptz not null default now()
);
revoke all on store_connection_config from public;

-- ضبط الاتصال: مالك بجلسة موقعة حيّة (نمط 048). ضبط الإعداد يحوّل القناة إلى
-- kind='store-webhook' ويرفض قناة تحمل إعداد Meta — الوجهان لا يجتمعان على
-- قناة واحدة لأن عقد المصادقة والتفسير مختلفان.
create or replace function set_store_connection_config(
  p_channel_id text, p_platform text, p_store_id text, p_webhook_secret text
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'set_store_connection_config: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'set_store_connection_config: owner session required' using errcode = '42501';
  end if;
  if not exists (select 1 from tenant_channels where id = p_channel_id and tenant_id = v_tenant and status = 'active') then
    return json_build_object('error', 'قناة غير موجودة');
  end if;
  if exists (select 1 from channel_meta_config where channel_id = p_channel_id) then
    return json_build_object('error', 'القناة مضبوطة لمنصة Meta — أنشئ قناة منفصلة للمتجر');
  end if;
  if p_platform is null or p_platform !~ '^[a-z0-9][a-z0-9_-]{1,39}$' then
    return json_build_object('error', 'منصة المتجر: أحرف لاتينية صغيرة وأرقام وشرطات (2-40)');
  end if;
  if p_store_id is null or p_store_id !~ '^\S{1,200}$' then
    return json_build_object('error', 'معرّف المتجر حتى 200 حرف بلا مسافات');
  end if;
  if p_webhook_secret is null or length(p_webhook_secret) < 16 or length(p_webhook_secret) > 200 then
    return json_build_object('error', 'سرّ الويبهوك 16 حرفًا على الأقل');
  end if;
  insert into store_connection_config (channel_id, platform, store_id, webhook_secret)
  values (p_channel_id, p_platform, p_store_id, p_webhook_secret)
  on conflict (channel_id) do update
    set platform = excluded.platform, store_id = excluded.store_id,
        webhook_secret = excluded.webhook_secret, updated_at = now();
  update tenant_channels set kind = 'store-webhook' where id = p_channel_id;
  return json_build_object('ok', true);
end $$;
revoke all on function set_store_connection_config(text, text, text, text) from public;
grant execute on function set_store_connection_config(text, text, text, text) to wakeel_app;

-- قراءة الإعداد للتحقق من التوقيع على المدخل العمومي: دور wakeel_auth فقط
create or replace function get_store_connection_config(p_channel_id text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'get_store_connection_config: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  return (select json_build_object('platform', sc.platform, 'storeId', sc.store_id, 'webhookSecret', sc.webhook_secret)
            from store_connection_config sc join tenant_channels ch on ch.id = sc.channel_id
           where sc.channel_id = p_channel_id and ch.status = 'active');
end $$;
revoke all on function get_store_connection_config(text) from public;
grant execute on function get_store_connection_config(text) to wakeel_auth;

-- سياق قناة متجر لحدث ويبهوك: يُصدر بعد تحقق HMAC في التطبيق — نفس شكل سياق
-- القناة (037/048)، والتوقيع نفسه مربوط بالقناة والمستأجر فلا يُزرع على غيرهما.
create or replace function issue_store_channel_context(p_channel_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_store_channel_context: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  select ch.tenant_id into t from tenant_channels ch join store_connection_config sc on sc.channel_id = ch.id
   where ch.id = p_channel_id and ch.status = 'active';
  if not found then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end $$;
revoke all on function issue_store_channel_context(text) from public;
grant execute on function issue_store_channel_context(text) to wakeel_auth;

-- صندوق الوارد: تخزين متين بلا تفسير تجاري. applied = هوية الحدث تطابق إعداد
-- الاتصال ومحوّل المنصة تعرّف عليها؛ quarantined = محجوز للمراجعة (منصة غير
-- مدعومة، متجر لا يطابق الإعداد، أو مغلّف غير صالح)؛ duplicate = إعادة تسليم
-- حرفية لمفتاح عدم التكرار نفسه. لا حذف: الإعادة والحجز سجلّان دائمان.
create table if not exists store_webhook_events (
  id bigserial primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  channel_id text not null references tenant_channels(id) on delete cascade,
  idempotency_key text not null,
  platform text not null,
  store_id text not null,
  event_type text not null,
  event_id text not null,
  emitted_at timestamptz,
  raw_hash text not null,
  payload jsonb not null,
  verdict text not null check (verdict in ('applied', 'duplicate', 'quarantined')),
  note text,
  created_at timestamptz not null default now()
);
create unique index if not exists store_webhook_events_tenant_key
  on store_webhook_events (tenant_id, idempotency_key);
create index if not exists store_webhook_events_channel_time
  on store_webhook_events (channel_id, created_at desc);
revoke all on store_webhook_events from public;

-- إدراج حدث متجر تحت سياق قناة موقّع. لا ثقة بمفاتيح المتصل: مفتاح عدم التكرار
-- يُعاد تركيبه من الأجزاء داخل القاعدة ويُرفض أي مفتاح مُمرَّر لا يطابقها.
-- المستأجر والقناة من إعدادات الجلسة الموقعة، لا من معاملات.
create or replace function ingest_store_event(
  p_platform text, p_store_id text, p_event_type text, p_event_id text,
  p_emitted_at timestamptz, p_key text, p_raw_hash text, p_payload jsonb,
  p_verdict text, p_note text
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_channel text := current_setting('app.channel_id', true);
  v_expected text;
  v_id bigint;
begin
  if session_user not in ('wakeel_app', 'wakeel_platform') then
    raise exception 'ingest_store_event: role not authorized' using errcode = '42501';
  end if;
  if not tenant_channel_ctx_valid() then
    raise exception 'ingest_store_event: signed channel context required' using errcode = '42501';
  end if;
  if not exists (select 1 from tenant_channels where id = v_channel and kind = 'store-webhook') then
    raise exception 'ingest_store_event: channel is not a store webhook' using errcode = '42501';
  end if;
  if p_verdict not in ('applied', 'quarantined') then
    return json_build_object('error', 'حكم غير معروف');
  end if;
  if p_platform is null or p_store_id is null or p_event_type is null or p_event_id is null
     or p_raw_hash is null or p_payload is null then
    return json_build_object('error', 'حقول ناقصة');
  end if;
  v_expected := p_platform || ':' || p_store_id || ':' || p_event_type || ':' || p_event_id;
  if p_key is null or p_key <> v_expected or length(p_key) > 900 then
    return json_build_object('error', 'مفتاح عدم التكرار لا يطابق أجزاءه');
  end if;
  insert into store_webhook_events
    (tenant_id, channel_id, idempotency_key, platform, store_id, event_type, event_id,
     emitted_at, raw_hash, payload, verdict, note)
  values (v_tenant, v_channel, p_key, p_platform, p_store_id, p_event_type, p_event_id,
          p_emitted_at, p_raw_hash, p_payload, p_verdict, left(coalesce(p_note, ''), 200))
  on conflict (tenant_id, idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then
    return json_build_object('verdict', 'duplicate', 'duplicate', true);
  end if;
  return json_build_object('verdict', p_verdict, 'duplicate', false, 'eventRowId', v_id);
end $$;
revoke all on function ingest_store_event(text, text, text, text, timestamptz, text, text, jsonb, text, text) from public;
grant execute on function ingest_store_event(text, text, text, text, timestamptz, text, text, jsonb, text, text) to wakeel_app;

-- قراءة صندوق الوارد: مالك بجلسة موقعة — الحمولة الخام تبقى في القاعدة ولا
-- تعبر الدالة (تُقرأ لاحقًا بمسار مراجعة مخصص عند الحاجة).
create or replace function list_store_events(p_channel_id text, p_limit int default 50) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'list_store_events: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'list_store_events: owner session required' using errcode = '42501';
  end if;
  return coalesce((select json_agg(row_to_json(x)) from (
    select id, event_type as "eventType", event_id as "eventId", verdict, note,
           emitted_at as "emittedAt", created_at as "createdAt"
      from store_webhook_events
     where tenant_id = v_tenant and channel_id = p_channel_id
     order by id desc limit greatest(1, least(coalesce(p_limit, 50), 200))
  ) x), '[]'::json);
end $$;
revoke all on function list_store_events(text, int) from public;
grant execute on function list_store_events(text, int) to wakeel_app;
