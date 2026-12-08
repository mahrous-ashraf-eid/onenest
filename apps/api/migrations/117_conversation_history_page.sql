-- Conversation list keyset read only, no message/consent/state changes.
create index conversations_tenant_history_page on conversations(tenant_id,created_at desc,id desc);
