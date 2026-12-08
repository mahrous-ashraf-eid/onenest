-- موارد الخدمة (دكاترة/موظفون/غرف): سجل الموارد لكل منتج خدمة.
-- المرحلة 1: السجل + الربط الاختياري بالحجز (resource_id) — محرك الخانات لكل مورد مرحلة لاحقة.
-- سياسات RLS بالشكل الموقّع منذ الإنشاء (لا نكرر خطأ 078).

create table if not exists service_resources (
  id text primary key,
  tenant_id text not null,
  product_id text not null,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);

alter table service_resources enable row level security;
alter table service_resources force row level security;

drop policy if exists service_resources_signed on service_resources;
create policy service_resources_signed on service_resources for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

grant select, insert, update on service_resources to wakeel_app;

-- تعيين الحجز لمورد اختياري (null = المورد الضمني الوحيد لخدمة بلا موارد مسجلة)
alter table bookings add column if not exists resource_id text;
alter table bookings drop constraint if exists bookings_resource_fk;
alter table bookings add constraint bookings_resource_fk
  foreign key (tenant_id, resource_id) references service_resources (tenant_id, id) on delete restrict;
