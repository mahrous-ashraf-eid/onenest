-- مفاتيح خارجية مركبة (tenant_id + id): مرجعية المستأجر تُفحص على مستوى القاعدة،
-- فلا يربط مستأجر صفًا بكيان مستأجر آخر حتى لو تجاوز فحص التطبيق (فحص FK يتجاوز RLS).
create unique index if not exists products_tenant_id_id_uq on products (tenant_id, id);
create unique index if not exists conversations_tenant_id_id_uq on conversations (tenant_id, id);
create unique index if not exists content_plans_tenant_id_id_uq on content_plans (tenant_id, id);
create unique index if not exists credit_batches_tenant_id_id_uq on credit_batches (tenant_id, id);

alter table orders drop constraint if exists orders_product_id_fkey;
alter table orders add constraint orders_tenant_product_fk
  foreign key (tenant_id, product_id) references products (tenant_id, id);

alter table inbox_messages drop constraint if exists inbox_messages_conversation_id_fkey;
alter table inbox_messages add constraint inbox_messages_tenant_conversation_fk
  foreign key (tenant_id, conversation_id) references conversations (tenant_id, id);

alter table plan_items drop constraint if exists plan_items_plan_id_fkey;
alter table plan_items add constraint plan_items_tenant_plan_fk
  foreign key (tenant_id, plan_id) references content_plans (tenant_id, id);

alter table plan_items drop constraint if exists plan_items_product_id_fkey;
alter table plan_items add constraint plan_items_tenant_product_fk
  foreign key (tenant_id, product_id) references products (tenant_id, id) match simple;

alter table ledger_entries drop constraint if exists ledger_entries_batch_id_fkey;
alter table ledger_entries add constraint ledger_entries_tenant_batch_fk
  foreign key (tenant_id, batch_id) references credit_batches (tenant_id, id) match simple;
