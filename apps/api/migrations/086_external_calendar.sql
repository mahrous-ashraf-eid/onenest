-- 086: تسوية التقويم الخارجي (P2، موجه التصميم §6) — اتجاه وارد فقط، مستورد محلي
-- موسوم (ics-fixture) بلا أي شبكة. الأحداث الخارجية تمنع الخانات الجديدة، وتداخلها
-- مع حجز قائم ينشئ بند تسوية مرئيًا للتاجر — لا إلغاء آلي ولا أسبقية محلية صامتة.
create table if not exists external_calendar_sources (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  product_id text not null,
  resource_id text,
  label text not null default '',
  kind text not null default 'ics-fixture' check (kind in ('ics-fixture')),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id, resource_id) references service_resources (tenant_id, product_id, id) on delete cascade
);

create table if not exists external_busy_events (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  source_id text not null references external_calendar_sources(id) on delete cascade,
  product_id text not null,
  resource_id text,
  external_event_id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  summary text not null default '',
  created_at timestamptz not null default now(),
  unique (tenant_id, source_id, external_event_id),
  check (starts_at < ends_at),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);
create index if not exists external_busy_scope on external_busy_events (tenant_id, product_id, ends_at);

create unique index if not exists bookings_tenant_id_uq on bookings (tenant_id, id);

create table if not exists booking_reconciliation (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  booking_id text not null,
  busy_event_id text not null references external_busy_events(id) on delete cascade,
  kind text not null default 'overlap_imported_busy' check (kind in ('overlap_imported_busy')),
  status text not null default 'open' check (status in ('open','rebooked','canceled','dismissed')),
  resolution_note text not null default '',
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (booking_id, busy_event_id),
  foreign key (tenant_id, booking_id) references bookings (tenant_id, id) on delete cascade
);
create index if not exists booking_reconciliation_tenant on booking_reconciliation (tenant_id, status, created_at desc);

alter table external_calendar_sources enable row level security;
alter table external_calendar_sources force row level security;
alter table external_busy_events enable row level security;
alter table external_busy_events force row level security;
alter table booking_reconciliation enable row level security;
alter table booking_reconciliation force row level security;

create policy tenant_signed on external_calendar_sources for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
create policy tenant_signed on external_busy_events for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
create policy tenant_signed on booking_reconciliation for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

grant select, insert on external_calendar_sources to wakeel_app;
grant select, insert on external_busy_events to wakeel_app;
grant select, insert, update (status, resolution_note, resolved_at) on booking_reconciliation to wakeel_app;
