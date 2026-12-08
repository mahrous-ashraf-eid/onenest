-- Egypt regions and dynamic merchant overrides. Existing summaries are untouched.
insert into shipping_rates(governorate,price,status)values('القليوبية',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الشرقية',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الدقهلية',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('المنوفية',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('البحيرة',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('كفر الشيخ',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('دمياط',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('بورسعيد',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الإسماعيلية',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('السويس',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الفيوم',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('بني سويف',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('المنيا',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('أسيوط',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('سوهاج',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('قنا',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الأقصر',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('أسوان',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('البحر الأحمر',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('الوادي الجديد',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('مطروح',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('شمال سيناء',80,'provisional')on conflict do nothing;
insert into shipping_rates(governorate,price,status)values('جنوب سيناء',80,'provisional')on conflict do nothing;
create or replace function merchant_shipping_rates() returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true);cfg public.tenant_shipping_config%rowtype;rs jsonb;
begin
 if session_user<>'wakeel_app' or not coalesce(public.tenant_ctx_valid() or public.tenant_channel_ctx_valid(),false) then raise exception 'signed context required' using errcode='42501';end if;
 perform pg_advisory_xact_lock_shared(hashtextextended('shipping:'||t,0));
 select * into cfg from public.tenant_shipping_config where tenant_id=t;
 select jsonb_agg(jsonb_build_object('governorate',s.governorate,'price',case when cfg.tenant_id is null then s.price else coalesce((cfg.overrides->>s.governorate)::numeric,cfg.default_price)end,'status',case when cfg.tenant_id is null then 'provisional' else 'merchant_configured'end)order by s.governorate)into rs from (select governorate,price from public.shipping_rates union all select key, cfg.default_price from jsonb_each(coalesce(cfg.overrides,'{}'::jsonb)) where not exists(select 1 from public.shipping_rates where governorate=key)) s;
 return jsonb_build_object('country','EG','currency','EGP','configured',cfg.tenant_id is not null,'revision',coalesce(cfg.revision,0),'defaultPrice',cfg.default_price,'overrides',coalesce(cfg.overrides,'{}'::jsonb),'rates',rs);
end $$;
revoke all on function merchant_shipping_rates() from public;
grant execute on function merchant_shipping_rates() to wakeel_app;
create or replace function set_merchant_shipping(p_revision integer,p_default numeric,p_overrides jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare t text:=public.outbound_owner_boundary();k text;v jsonb;n integer;
begin
 if session_user<>'wakeel_app' then raise exception 'app required' using errcode='42501';end if;
 if p_revision is null or p_revision<0 or p_default is null or p_default<0 or p_default>100000 or p_default<>round(p_default,2) or p_overrides is null or jsonb_typeof(p_overrides)<>'object' then raise exception 'invalid shipping config' using errcode='22023';end if;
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

-- The same fallback is used by signed channel quote creation.
do $$declare d text;old text:='select (r->>''price'')::numeric into v_ship from jsonb_array_elements(public.merchant_shipping_rates()->''rates'')r where r->>''governorate''=p_governorate;';begin
 d:=pg_get_functiondef('channel_order_create(text,integer,text,text,text,text,text,text,text,text,text,text,text)'::regprocedure);
 if position(old in d)=0 then raise exception 'shipping source contract changed';end if;
 execute replace(d,old,'select coalesce((select (r->>''price'')::numeric from jsonb_array_elements(cfg->''rates'')r where r->>''governorate''=p_governorate),(cfg->>''defaultPrice'')::numeric) into v_ship from (select public.merchant_shipping_rates() cfg)x;');
end $$;
