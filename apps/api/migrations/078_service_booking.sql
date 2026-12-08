-- حجز الخدمات (التصميم: docs/service-booking-design.md): نوع المنتج خدمة، توافر أسبوعي،
-- تعتيم استثناءات، وحجوزات بدورة حياة صريحة — الخانات محسوبة لا مُخزنة.
alter table tenants add column if not exists timezone text not null default 'Africa/Cairo';
-- بوابة إلزامية: لا خانات ولا حجوزات حتى يؤكد التاجر منطقته بنفسه (لا افتراض صامت)
alter table tenants add column if not exists timezone_confirmed_at timestamptz;

-- تحديث عمودَي المنطقة فقط بدور التطبيق، بسياسة RLS بسياق موقّع — لا تحديث عام على tenants
drop policy if exists tenants_upd_tz_signed on tenants;
create policy tenants_upd_tz_signed on tenants for update using (
  current_user in ('wakeel', 'wakeel_platform')
  or (id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant update (timezone, timezone_confirmed_at) on tenants to wakeel_app;

alter table products add column if not exists kind text not null default 'goods'
  check (kind in ('goods','service'));
alter table products add column if not exists duration_minutes integer;
alter table products add column if not exists buffer_minutes integer not null default 0
  check (buffer_minutes between 0 and 120);
alter table products add column if not exists capacity_per_slot integer not null default 1
  check (capacity_per_slot between 1 and 50);
alter table products add column if not exists booking_window_days integer not null default 30
  check (booking_window_days between 1 and 180);
alter table products drop constraint if exists products_service_duration;
alter table products add constraint products_service_duration
  check (kind <> 'service' or (duration_minutes is not null and duration_minutes between 5 and 480));

create table if not exists service_availability (
  id text primary key,
  tenant_id text not null,
  product_id text not null,
  weekday integer not null check (weekday between 0 and 6),
  start_min integer not null check (start_min between 0 and 1439),
  end_min integer not null check (end_min between 1 and 1440),
  check (start_min < end_min),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);

create table if not exists service_blackouts (
  id text primary key,
  tenant_id text not null,
  product_id text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  active boolean not null default true,
  check (starts_at < ends_at),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);

create table if not exists bookings (
  id text primary key,
  tenant_id text not null,
  product_id text not null,
  customer_name text not null,
  phone text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'pending_confirm'
    check (status in ('pending_confirm','confirmed','completed','no_show','canceled')),
  external_event_id text,
  cancel_reason text not null default '',
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  canceled_at timestamptz,
  unique (tenant_id, external_event_id),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);

alter table service_availability enable row level security;
alter table service_availability force row level security;
alter table service_blackouts enable row level security;
alter table service_blackouts force row level security;
alter table bookings enable row level security;
alter table bookings force row level security;

drop policy if exists service_availability_signed on service_availability;
create policy service_availability_signed on service_availability for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists service_blackouts_signed on service_blackouts;
create policy service_blackouts_signed on service_blackouts for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists bookings_signed on bookings;
create policy bookings_signed on bookings for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

-- التوافر يُستبدل مجموعةً (delete+insert داخل معاملة) والتعتيم يُبدَّل نشاطه — لا حذف للحجوزات
grant select, insert, update, delete on service_availability to wakeel_app;
grant select, insert, update on service_blackouts to wakeel_app;
grant select, insert, update on bookings to wakeel_app;
