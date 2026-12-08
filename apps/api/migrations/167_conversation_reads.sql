-- Per-user read watermark for inbox conversations (unread marks). Internal only.
create table if not exists conversation_reads (
  tenant_id text not null references tenants(id),
  user_id text not null,
  conversation_id text not null,
  read_count int not null default 0 check (read_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
create index if not exists conversation_reads_tenant on conversation_reads (tenant_id, user_id);
alter table conversation_reads enable row level security;
alter table conversation_reads force row level security;
drop policy if exists conversation_reads_all on conversation_reads;
create policy conversation_reads_all on conversation_reads for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update on conversation_reads to wakeel_app;
