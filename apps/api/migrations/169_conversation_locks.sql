-- Soft lock: shows who is answering a conversation so two people do not reply at once. Expires on its own.
create table if not exists conversation_locks (
  tenant_id text not null references tenants(id),
  conversation_id text not null,
  user_id text not null,
  holder_label text not null default '',
  expires_at timestamptz not null,
  primary key (tenant_id, conversation_id)
);
alter table conversation_locks enable row level security;
alter table conversation_locks force row level security;
drop policy if exists conversation_locks_all on conversation_locks;
create policy conversation_locks_all on conversation_locks for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update, delete on conversation_locks to wakeel_app;
