-- Forward repair: live owner authority is rechecked after channel lock wait.
create or replace function resolve_channel_config_conflict(p_channel_id text, p_keep text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'resolve_channel_config_conflict: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'resolve_channel_config_conflict: owner session required' using errcode = '42501';
  end if;
  if p_keep not in ('meta', 'store') then
    return json_build_object('error', 'الاختيار meta أو store فقط');
  end if;
  perform 1 from tenant_channels where id = p_channel_id for update;
  perform outbound_owner_boundary();
  if not exists (select 1 from tenant_channels
                  where id = p_channel_id and tenant_id = v_tenant and status = 'conflicted') then
    return json_build_object('error', 'لا حالة مختلطة على هذه القناة');
  end if;
  if not exists (select 1 from channel_meta_config where channel_id = p_channel_id)
     or not exists (select 1 from store_connection_config where channel_id = p_channel_id) then
    return json_build_object('error', 'أحد الإعدادين غير موجود — لا شيء ليُحل');
  end if;
  if p_keep = 'meta' then
    delete from store_connection_config where channel_id = p_channel_id;
    update tenant_channels set kind = 'webhook-inbound', status = 'active' where id = p_channel_id;
  else
    delete from channel_meta_config where channel_id = p_channel_id;
    update tenant_channels set kind = 'store-webhook', status = 'active' where id = p_channel_id;
  end if;
  return json_build_object('ok', true, 'kept', p_keep);
end $$;
revoke all on function resolve_channel_config_conflict(text, text) from public;
grant execute on function resolve_channel_config_conflict(text, text) to wakeel_app;
