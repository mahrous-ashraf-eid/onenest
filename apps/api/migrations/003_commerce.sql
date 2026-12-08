-- شريحة المنتجات والأوردرات (COD) لكل مستأجر، بنفس نمط عزل RLS
create table if not exists products (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  title text not null,
  price numeric(10,2) not null check (price >= 0),
  status text not null default 'active' check (status in ('active','archived')),
  created_at timestamptz not null default now()
);

create table if not exists orders (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  product_id text not null references products(id),
  qty integer not null check (qty > 0),
  customer_name text not null,
  phone text not null,
  governorate text not null default '',
  status text not null default 'new' check (status in ('new','confirmed','shipped','delivered','canceled')),
  created_at timestamptz not null default now()
);

alter table products enable row level security;
alter table products force row level security;
alter table orders enable row level security;
alter table orders force row level security;

drop policy if exists products_all on products;
create policy products_all on products for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

drop policy if exists orders_all on orders;
create policy orders_all on orders for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

grant select, insert, update, delete on products to wakeel_app;
grant select, insert, update, delete on orders to wakeel_app;
