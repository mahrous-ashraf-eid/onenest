-- Trigger entry point is not an application-callable operation.
revoke all on function sync_stock_alert_for_product() from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;

create or replace function set_merchant_shipping(p_revision integer,p_default numeric,p_overrides jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t text:=public.outbound_owner_boundary();k text;v jsonb;n integer;
begin
 if session_user<>'wakeel_app' then raise exception 'app required' using errcode='42501';end if;
 if p_revision is null or p_revision<0 or p_default is null or p_default<0 or p_default>100000 or p_default<>round(p_default,2) or p_overrides is null or jsonb_typeof(p_overrides)<>'object' then raise exception 'invalid shipping config' using errcode='22023';end if;
 if (select count(*) from jsonb_object_keys(p_overrides))>100 then raise exception 'too many shipping overrides' using errcode='22023';end if;
 for k,v in select * from jsonb_each(p_overrides)loop
  if length(k)<1 or length(k)>80 or k<>btrim(k) or k in ('__proto__','prototype','constructor') or jsonb_typeof(v)<>'number' or (v#>>'{}')::numeric<0 or (v#>>'{}')::numeric>100000 or (v#>>'{}')::numeric<>round((v#>>'{}')::numeric,2) then raise exception 'invalid shipping override' using errcode='22023';end if;
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('shipping:'||t,0));
 select revision into n from public.tenant_shipping_config where tenant_id=t;
 perform public.outbound_owner_boundary();
 if coalesce(n,0)<>p_revision then return jsonb_build_object('error','revision_conflict');end if;
 insert into public.tenant_shipping_config(tenant_id,default_price,overrides)values(t,p_default,p_overrides)
 on conflict(tenant_id)do update set default_price=excluded.default_price,overrides=excluded.overrides,revision=tenant_shipping_config.revision+1,updated_at=clock_timestamp();
 return public.merchant_shipping_rates();
end $$;
revoke all on function set_merchant_shipping(integer,numeric,jsonb) from public;
grant execute on function set_merchant_shipping(integer,numeric,jsonb) to wakeel_app;

-- Runtime may inspect migration state, never forge it or expose helper calls to PUBLIC.
revoke insert,update,delete,truncate,references,trigger on _migrations from wakeel_app;
revoke all on function is_tenant_member(text,text) from public;
revoke all on function is_tenant_owner(text,text) from public;
