-- Confirmed business/audit history is retained; personal erasure is separate from deletion.
-- Nullable account links do not block account deletion. Stable opaque references retain provenance.
alter table sf_orders add column quote_actor_ref text;
alter table sf_orders add column confirmed_actor_ref text;
alter table sf_orders add column audit_policy text not null default 'sandbox-confirmed-retained-v1';
update sf_orders set
  quote_actor_ref=case when quote_actor_id is null then null else encode(sha256(convert_to(to_json(quote_actor_id)::text,'UTF8')),'hex') end,
  confirmed_actor_ref=case when confirmed_actor_id is null then null else encode(sha256(convert_to(to_json(confirmed_actor_id)::text,'UTF8')),'hex') end;
alter table sf_orders drop constraint sf_orders_quote_actor_id_fkey;
alter table sf_orders drop constraint sf_orders_confirmed_actor_id_fkey;
alter table sf_orders add constraint sf_orders_quote_actor_id_fkey foreign key(quote_actor_id) references users(id) on delete set null;
alter table sf_orders add constraint sf_orders_confirmed_actor_id_fkey foreign key(confirmed_actor_id) references users(id) on delete set null;
