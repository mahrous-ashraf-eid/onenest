-- Forward repair for already-applied122. Preserve rows, grants and declarations.
create or replace function enforce_assistant_payment_method() returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare m text[];applicable boolean;begin
 if new.source_quote_id is null then return new;end if;
 if TG_OP='INSERT' then applicable:=true;
 else applicable:=new.source_quote_id is distinct from old.source_quote_id or new.payment_method is distinct from old.payment_method
   or (new.status is distinct from old.status and new.status in('customer_confirmed','confirmed'));
 end if;
 -- Never freeze cancellation/fulfilment or unrelated updates to an existing order.
 if not applicable or new.status in('canceled','shipped','delivered') then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-payment:'||new.tenant_id,0));
 select methods into m from public.tenant_payment_methods where tenant_id=new.tenant_id;
 if found and not new.payment_method=any(m) then raise exception 'merchant payment method unavailable' using errcode='22023';end if;return new;end$$;
revoke all on function enforce_assistant_payment_method() from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
drop trigger assistant_payment_method on orders;
create trigger assistant_payment_method before insert or update of payment_method,source_quote_id,status on orders for each row execute function enforce_assistant_payment_method();
