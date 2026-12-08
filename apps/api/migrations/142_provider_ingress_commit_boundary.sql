-- Same lock order as connector configuration mutations: channel, then config.
create function provider_ingress_boundary() returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
declare sig text:=current_setting('app.tenant_sig',true);t text:=current_setting('app.tenant_id',true);ch text:=current_setting('app.channel_id',true);begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'provider ingress requires read committed' using errcode='42501';end if;
 if sig not like 'meta.%' and sig not like 'store.%' then raise exception 'provider context required' using errcode='42501';end if;
 perform 1 from tenant_channels where id=ch and tenant_id=t and status='active' for share;
 if not found then raise exception 'active provider channel required' using errcode='42501';end if;
 if sig like 'meta.%' then
  perform 1 from channel_meta_config where channel_id=ch for share;
 else
  perform 1 from store_connection_config where channel_id=ch for share;
 end if;
 if not found or not tenant_channel_ctx_valid() then raise exception 'current provider config required' using errcode='42501';end if;
 return true;
end$$;
revoke all on function provider_ingress_boundary() from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function provider_ingress_boundary() to wakeel_app;
