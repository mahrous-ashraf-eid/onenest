-- مفتاح مركب (مستأجر+منتج+مورد): لا يكفي تحقق التطبيق — قاعدة البيانات نفسها ترفض
-- حجزًا بمورد من منتج آخر. NULL يبقى مسربًا ضمنيًا (الحجوزات قبل الموارد).
alter table service_resources drop constraint if exists service_resources_tenant_id_product_id_id_key;
alter table service_resources add constraint service_resources_tenant_id_product_id_id_key
  unique (tenant_id, product_id, id);
alter table bookings drop constraint if exists bookings_resource_fk;
alter table bookings add constraint bookings_resource_fk
  foreign key (tenant_id, product_id, resource_id)
  references service_resources (tenant_id, product_id, id) on delete restrict;
