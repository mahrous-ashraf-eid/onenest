-- مخطط المحتوى الأسبوعي: توليد mock موسوم → موافقة التاجر → جدولة محلية موسومة (لا نشر فعلي)
create table if not exists content_plans (
  id text primary key,
  tenant_id text not null references tenants(id),
  week_start date not null,
  status text not null default 'draft' check (status in ('draft','approved','scheduled')),
  charged_points numeric(10,2) not null default 0,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create table if not exists plan_items (
  id text primary key,
  tenant_id text not null references tenants(id),
  plan_id text not null references content_plans(id),
  day_index integer not null check (day_index between 0 and 6),
  product_id text references products(id),
  caption text not null,
  caption_mock boolean not null default true,
  status text not null default 'pending' check (status in ('pending','approved','rejected','scheduled')),
  scheduled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists plan_items_plan on plan_items (plan_id, day_index);
alter table content_plans enable row level security;
alter table content_plans force row level security;
alter table plan_items enable row level security;
alter table plan_items force row level security;
drop policy if exists content_plans_all on content_plans;
create policy content_plans_all on content_plans for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);
drop policy if exists plan_items_all on plan_items;
create policy plan_items_all on plan_items for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update, delete on content_plans to wakeel_app;
grant select, insert, update, delete on plan_items to wakeel_app;
