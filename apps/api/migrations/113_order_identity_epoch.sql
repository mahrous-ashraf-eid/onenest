-- Every deliberate product replacement is a new order identity epoch, including
-- A -> B -> A. Legacy unknown names and existing fingerprints stay unchanged until
-- an actual terms edit/replacement, not merely deployment or a status update.
alter table orders add column product_identity_revision bigint not null default 0;

create or replace function capture_order_product_title() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if TG_OP='INSERT' or new.product_id is distinct from old.product_id then
  select title into new.product_title_snapshot from products
   where id=new.product_id and tenant_id=new.tenant_id for share;
  if not found then raise exception 'order product not found' using errcode='23503'; end if;
  if TG_OP='INSERT' then new.product_identity_revision:=1;
  else new.product_identity_revision:=old.product_identity_revision+1; end if;
 else
  new.product_title_snapshot:=old.product_title_snapshot;
  new.product_identity_revision:=old.product_identity_revision;
 end if;
 return new;
end $$;

create or replace function orders_terms_fingerprint_trg() returns trigger
language plpgsql as $$
declare base text;
begin
 base:=order_terms_fingerprint(
    new.product_id, new.qty, new.unit_price, new.shipping, new.total,
    new.customer_name, new.phone, new.governorate, new.address_details,
    new.landmark, new.notes, new.payment_method, new.payment_reference);
 if new.product_identity_revision>0 then
  new.terms_fingerprint:=md5(jsonb_build_array(base,new.product_title_snapshot,new.product_identity_revision)::text);
 else
  -- Historical identity is unknown. Preserve the old algorithm and do not
  -- retrofit an alleged title or manufacture a new legacy consent on upgrade.
  new.terms_fingerprint:=base;
 end if;
 return new;
end $$;
