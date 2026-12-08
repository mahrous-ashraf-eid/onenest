-- Forward repair: channel configuration has no network IO; lock live authority through local write.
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
  -- Revalidate after the channel row wait; revoke/logout committed meanwhile wins.
  perform outbound_owner_boundary();
  if not exists (select 1 from tenant_channels where id=p_channel_id and tenant_id=v_tenant and status='active') then
    return json_build_object('error','channel-not-active');
  end if;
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

