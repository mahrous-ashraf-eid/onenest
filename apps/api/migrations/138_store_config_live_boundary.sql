-- Forward repair: revalidate live authority and active channel after row wait.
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
  perform outbound_owner_boundary();
  if not exists (select 1 from tenant_channels where id=p_channel_id and tenant_id=v_tenant and status='active') then
    return json_build_object('error','channel-not-active');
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
