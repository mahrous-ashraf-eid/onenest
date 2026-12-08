-- Local-only shopper sandbox. No real store, payment or messaging credentials.
create table sf_catalog (
  tenant_id text not null references tenants(id), id text not null,
  title text not null, unit_minor integer not null check(unit_minor between 0 and 100000000),
  shipping_minor integer not null check(shipping_minor between 0 and 1000000),
  stock integer not null check(stock between 0 and 1000000), version integer not null default 1,
  primary key(tenant_id,id)
);
create table sf_orders (
  tenant_id text not null references tenants(id), id text not null, shopper_id text not null,
  request_key text not null, request_hash text not null, product_id text not null,
  qty integer not null check(qty between 1 and 100), title text not null,
  unit_minor integer not null, shipping_minor integer not null, total_minor bigint not null,
  catalog_version integer not null, delivery_address text not null,
  confirmation_token text not null, expires_at timestamptz not null,
  status text not null check(status in ('summary','confirmed')) default 'summary',
  confirmed_at timestamptz, primary key(tenant_id,id),
  unique(tenant_id,shopper_id,request_key),
  foreign key(tenant_id,product_id) references sf_catalog(tenant_id,id)
);
create table sf_outbox (
  tenant_id text not null, id text not null, order_id text not null,
  destination text not null check(destination in ('mock-shopper','mock-merchant')),
  payload jsonb not null, status text not null default 'pending' check(status in ('pending','sent','attention')),
  attempts integer not null default 0, next_attempt_at timestamptz not null default now(),
  last_error text, sent_at timestamptz,
  primary key(tenant_id,id), unique(tenant_id,order_id,destination),
  foreign key(tenant_id,order_id) references sf_orders(tenant_id,id)
);
create table sf_message_sink (
  tenant_id text not null, id text not null, destination text not null,
  payload jsonb not null, received_at timestamptz not null default now(),
  primary key(tenant_id,id), foreign key(tenant_id,id) references sf_outbox(tenant_id,id)
);
-- No platform override. The caller must already have passed merchant section access.
-- Like the base application, this RLS context is not a defense against stolen DB credentials.
do $$ declare t text; begin
  foreach t in array array['sf_catalog','sf_orders','sf_outbox','sf_message_sink'] loop
    execute format('alter table %I enable row level security',t);
    execute format('alter table %I force row level security',t);
    execute format('create policy tenant_scope on %I for all using (tenant_id=current_setting(''app.tenant_id'',true)) with check (tenant_id=current_setting(''app.tenant_id'',true))',t);
    execute format('grant select,insert,update on %I to wakeel_app',t);
  end loop;
end $$;
