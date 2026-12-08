-- Keyset read acceleration only, no business value changes.
create index orders_tenant_history_page on orders(tenant_id,created_at desc,id desc);
