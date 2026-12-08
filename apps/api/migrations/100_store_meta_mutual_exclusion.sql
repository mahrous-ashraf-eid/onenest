-- 100 (مراجعة 134): الاستبعاد المتبادل لإعدادَي Meta/المتجر على القناة الواحدة.
-- 098 رفضت متجرًا فوق Meta لكنها لم ترفض Meta فوق متجر، فكان مسارا الويبهوك
-- الموقَّعان يعملان معًا على قناة store-webhook. الإصلاح:
--  1) set_channel_meta_config يرفض قناة تحمل إعداد متجر (متبادل مع 098).
--  2) الدالتان تقفلان صف القناة FOR UPDATE قبل فحص الاستبعاد: إعدادان متوازيان
--     على القناة نفسها يتسلسلان على القفل، فلا يجتاز الاثنان الفحص الأولي معًا.
--  3) سلوك ترقية محدد لأي حالة مختلطة قائمة: الإعداد الأقدم (updated_at) يبقى
--     والأحدث يُحذف ويُضبط kind وفق الفائز — قاعدة حتمية موثقة لا تخمين.

create or replace function reconcile_mixed_channel_configs() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_fixed int := 0;
begin
  for r in
    select ch.id, mc.updated_at as meta_at, sc.updated_at as store_at
      from tenant_channels ch
      join channel_meta_config mc on mc.channel_id = ch.id
      join store_connection_config sc on sc.channel_id = ch.id
    for update of ch
  loop
    if r.meta_at <= r.store_at then
      delete from store_connection_config where channel_id = r.id;
      update tenant_channels set kind = 'webhook-inbound' where id = r.id;
    else
      delete from channel_meta_config where channel_id = r.id;
      update tenant_channels set kind = 'store-webhook' where id = r.id;
    end if;
    v_fixed := v_fixed + 1;
  end loop;
  return v_fixed;
end $$;
revoke all on function reconcile_mixed_channel_configs() from public;
grant execute on function reconcile_mixed_channel_configs() to wakeel_app;

-- لا استدعاء لمرة واحدة هنا: نسخة 100 من الدالة كانت ستحذف الإعداد الأحدث صامتًا
-- (مراجعة 136). التسوية تتم بمعنى الحجر في 101 فقط؛ أي قاعدة طبّقت الاستدعاء
-- المحذوف هذا بصيغته القديمة تكون قد حذفت صفًا لا يستعيده ترحيل لاحق — يُوثَّق
-- ذلك صراحة ولا يُدّعى إصلاحه بأثر رجعي.

create or replace function set_channel_meta_config(
  p_channel_id text, p_phone_number_id text, p_verify_token text, p_app_secret text, p_platform text default 'whatsapp'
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
  -- قفل الصف قبل فحص الاستبعاد: إعداد متجر متوازٍ يتسلسل خلف هذا القفل
  perform 1 from tenant_channels where id = p_channel_id for update;
  if exists (select 1 from store_connection_config where channel_id = p_channel_id) then
    return json_build_object('error', 'القناة مضبوطة لمتجر — أنشئ قناة منفصلة لمنصة Meta');
  end if;
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{5,20}$' then
    return json_build_object('error', 'معرّف رقم الهاتف/الصفحة من Meta أرقام فقط');
  end if;
  if p_verify_token is null or length(p_verify_token) < 16 or length(p_verify_token) > 200 then
    return json_build_object('error', 'رمز التحقق 16 حرفًا على الأقل');
  end if;
  if p_app_secret is null or length(p_app_secret) < 16 or length(p_app_secret) > 200 then
    return json_build_object('error', 'سرّ التطبيق 16 حرفًا على الأقل');
  end if;
  if p_platform is null or p_platform not in ('whatsapp','messenger') then
    return json_build_object('error', 'المنصة whatsapp أو messenger فقط');
  end if;
  insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret, platform)
  values (p_channel_id, p_phone_number_id, p_verify_token, p_app_secret, p_platform)
  on conflict (channel_id) do update
    set phone_number_id = excluded.phone_number_id, verify_token = excluded.verify_token,
        app_secret = excluded.app_secret, platform = excluded.platform, updated_at = now();
  return json_build_object('ok', true);
end $$;
revoke all on function set_channel_meta_config(text, text, text, text, text) from public;
grant execute on function set_channel_meta_config(text, text, text, text, text) to wakeel_app;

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
  -- قفل الصف قبل فحص الاستبعاد: إعداد Meta متوازٍ يتسلسل خلف هذا القفل
  perform 1 from tenant_channels where id = p_channel_id for update;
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
