-- Merchant declaration of methods, not payment proof or provider configuration.
create table tenant_payment_methods(tenant_id text primary key references tenants(id) on delete cascade,methods text[] not null check(cardinality(methods) between 0 and 3 and methods<@array['cod','vodafone_cash','instapay']::text[]),revision bigint not null check(revision between 1 and 999999999999),updated_by text not null,updated_at timestamptz not null default clock_timestamp());
revoke all on tenant_payment_methods from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
alter table tenant_payment_methods enable row level security;alter table tenant_payment_methods force row level security;
create policy payment_methods_owner on tenant_payment_methods using(current_user='wakeel') with check(current_user='wakeel');
create function get_merchant_payment_methods() returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare t text:=current_setting('app.tenant_id',true);r public.tenant_payment_methods%rowtype;begin
 if session_user<>'wakeel_app' or not coalesce(public.tenant_ctx_valid(),false) then raise exception 'signed tenant membership required' using errcode='42501';end if;
 select * into r from public.tenant_payment_methods where tenant_id=t;
 if not found then return jsonb_build_object('configured',false,'methods',jsonb_build_array(),'revision',0,'paymentVerified',false);end if;
 return jsonb_build_object('configured',true,'methods',r.methods,'revision',r.revision,'updatedAt',r.updated_at,'paymentVerified',false);end$$;
create function set_merchant_payment_methods(p_expected bigint,p_methods text[]) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare t text:=public.outbound_owner_boundary();r public.tenant_payment_methods%rowtype;m text[];begin
 if session_user<>'wakeel_app' then raise exception 'app caller required' using errcode='42501';end if;
 if p_expected is null or p_expected not between 0 and 999999999998 or p_methods is null or cardinality(p_methods)>3 or array_ndims(p_methods)>1 or array_position(p_methods,null) is not null or not p_methods<@array['cod','vodafone_cash','instapay']::text[] or(select count(distinct x) from unnest(p_methods)x)<>cardinality(p_methods) then raise exception 'invalid merchant payment methods' using errcode='22023';end if;
 select coalesce(array_agg(x order by x),'{}') into m from unnest(p_methods)x;
 perform pg_advisory_xact_lock(hashtextextended('merchant-payment:'||t,0));perform public.outbound_owner_boundary();
 select * into r from public.tenant_payment_methods where tenant_id=t for update;
 if coalesce(r.revision,0)<>p_expected then return jsonb_build_object('error','payment-policy-changed');end if;
 insert into public.tenant_payment_methods(tenant_id,methods,revision,updated_by) values(t,m,p_expected+1,current_setting('app.user_id')) on conflict(tenant_id) do update set methods=excluded.methods,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=clock_timestamp();
 return public.get_merchant_payment_methods();end$$;
revoke all on function get_merchant_payment_methods(),set_merchant_payment_methods(bigint,text[]) from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function get_merchant_payment_methods(),set_merchant_payment_methods(bigint,text[]) to wakeel_app;
-- Commit-side policy enforcement for quote-linked assistant orders only.
-- Manual legacy orders without a source quote retain their existing contract.
create function enforce_assistant_payment_method() returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare m text[];begin
 if new.source_quote_id is null then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-payment:'||new.tenant_id,0));
 select methods into m from public.tenant_payment_methods where tenant_id=new.tenant_id;
 if found and not new.payment_method=any(m) then raise exception 'merchant payment method unavailable' using errcode='22023';end if;return new;end$$;
revoke all on function enforce_assistant_payment_method() from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
create trigger assistant_payment_method before insert or update of payment_method,source_quote_id on orders for each row execute function enforce_assistant_payment_method();
