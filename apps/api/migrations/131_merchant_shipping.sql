-- Merchant-configured local EGP shipping. Legacy four supported regions remain.
create table tenant_shipping_config(
 tenant_id text primary key references tenants(id) on delete cascade,
 default_price numeric(10,2) not null check(default_price>=0 and default_price<=100000),
 overrides jsonb not null default '{}' check(jsonb_typeof(overrides)='object'),
 revision integer not null default 1,
 updated_at timestamptz not null default now()
);
alter table tenant_shipping_config enable row level security;
alter table tenant_shipping_config force row level security;
create policy shipping_owner on tenant_shipping_config using(current_user='wakeel') with check(current_user='wakeel');
revoke all on tenant_shipping_config from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
create function merchant_shipping_rates() returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true);cfg public.tenant_shipping_config%rowtype;rs jsonb;
begin
 if session_user<>'wakeel_app' or not coalesce(public.tenant_ctx_valid() or public.tenant_channel_ctx_valid(),false) then raise exception 'signed context required' using errcode='42501';end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('shipping:'||t,0));
 select * into cfg from public.tenant_shipping_config where tenant_id=t;
 select jsonb_agg(jsonb_build_object('governorate',s.governorate,'price',case when cfg.tenant_id is null then s.price else coalesce((cfg.overrides->>s.governorate)::numeric,cfg.default_price)end,'status',case when cfg.tenant_id is null then 'provisional' else 'merchant_configured'end)order by s.governorate)into rs from public.shipping_rates s;
 return jsonb_build_object('country','EG','currency','EGP','configured',cfg.tenant_id is not null,'revision',coalesce(cfg.revision,0),'defaultPrice',cfg.default_price,'overrides',coalesce(cfg.overrides,'{}'::jsonb),'rates',rs);
end $$;
revoke all on function merchant_shipping_rates() from public;
grant execute on function merchant_shipping_rates() to wakeel_app;
create function set_merchant_shipping(p_revision integer,p_default numeric,p_overrides jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t text:=public.outbound_owner_boundary();k text;v jsonb;n integer;
begin
 if session_user<>'wakeel_app' then raise exception 'app required' using errcode='42501';end if;
 if p_revision is null or p_revision<0 or p_default is null or p_default<0 or p_default>100000 or p_default<>round(p_default,2) or p_overrides is null or jsonb_typeof(p_overrides)<>'object' then raise exception 'invalid shipping config' using errcode='22023';end if;
 for k,v in select * from jsonb_each(p_overrides)loop
  if not exists(select 1 from public.shipping_rates where governorate=k) or jsonb_typeof(v)<>'number' or (v#>>'{}')::numeric<0 or (v#>>'{}')::numeric>100000 or (v#>>'{}')::numeric<>round((v#>>'{}')::numeric,2) then raise exception 'invalid shipping override' using errcode='22023';end if;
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
-- Channel creation must use the same tenant resolver, never its global seed table.
do $$declare definition text;old_read text:='select price into v_ship from shipping_rates where governorate = p_governorate;';begin
 definition:=pg_get_functiondef('channel_order_create(text,integer,text,text,text,text,text,text,text,text,text,text,text)'::regprocedure);
 if position(old_read in definition)=0 then raise exception 'shipping source contract changed';end if;
 execute replace(definition,old_read,'select (r->>''price'')::numeric into v_ship from jsonb_array_elements(public.merchant_shipping_rates()->''rates'')r where r->>''governorate''=p_governorate;');
end $$;
