-- Freeze the product name shown by an order. Do not invent historical titles for
-- pre-migration rows: NULL explicitly means the original name was not recorded.
alter table orders add column product_title_snapshot text;

create or replace function capture_order_product_title() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if TG_OP='INSERT' or new.product_id is distinct from old.product_id then
  select title into new.product_title_snapshot from products
   where id=new.product_id and tenant_id=new.tenant_id for share;
  if not found then raise exception 'order product not found' using errcode='23503'; end if;
 else
  -- Order status/payment/draft updates cannot rewrite the recorded product name.
  new.product_title_snapshot := old.product_title_snapshot;
 end if;
 return new;
end $$;
create trigger orders_product_title before insert or update on orders
 for each row execute function capture_order_product_title();

-- The channel creator must return the same name the insert captured, not a
-- pre-insert product read that a concurrent rename could have superseded.
do $$
declare definition text;
begin
 definition:=pg_get_functiondef('channel_order_create(text,integer,text,text,text,text,text,text,text,text,text,text,text)'::regprocedure);
 if position('''productTitle'', p.title' in definition)=0 then
  raise exception 'channel order title return contract not found';
 end if;
 execute replace(definition,'''productTitle'', p.title','''productTitle'', o.product_title_snapshot');
end $$;
