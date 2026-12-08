-- الجولة 108: جداول لكل مورد — نوافذ توافر وتعتيمات قد تخص موردًا واحدًا.
-- resource_id NULL = نطاق الخدمة كاملة (السلوك الحالي). قيمة محددة = ذلك المسرب فقط.
alter table service_availability add column if not exists resource_id text;
alter table service_blackouts add column if not exists resource_id text;
alter table service_availability drop constraint if exists service_availability_resource_fk;
alter table service_availability add constraint service_availability_resource_fk
  foreign key (tenant_id, product_id, resource_id)
  references service_resources (tenant_id, product_id, id) on delete restrict;
alter table service_blackouts drop constraint if exists service_blackouts_resource_fk;
alter table service_blackouts add constraint service_blackouts_resource_fk
  foreign key (tenant_id, product_id, resource_id)
  references service_resources (tenant_id, product_id, id) on delete restrict;
