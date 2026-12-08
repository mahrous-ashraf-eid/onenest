-- Local only: saved staff replies (copied by hand, never sent) and a COD confirmation checklist per order.
create table if not exists quick_replies (
  id text primary key,
  tenant_id text not null references tenants(id),
  title text not null check (char_length(title) between 1 and 60),
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists quick_replies_tenant on quick_replies (tenant_id, created_at);
create table if not exists order_cod_checks (
  order_id text primary key references orders(id),
  tenant_id text not null references tenants(id),
  phone_ok boolean not null default false,
  address_ok boolean not null default false,
  price_ok boolean not null default false,
  time_ok boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table quick_replies enable row level security;
alter table quick_replies force row level security;
alter table order_cod_checks enable row level security;
alter table order_cod_checks force row level security;
drop policy if exists quick_replies_all on quick_replies;
create policy quick_replies_all on quick_replies for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
drop policy if exists order_cod_checks_all on order_cod_checks;
create policy order_cod_checks_all on order_cod_checks for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update, delete on quick_replies to wakeel_app;
grant select, insert, update on order_cod_checks to wakeel_app;
