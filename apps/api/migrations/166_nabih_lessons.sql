-- Owner-taught corrections for the local Nabih trial. Internal only: never sent, never published.
create table if not exists nabih_lessons (
  id text primary key,
  tenant_id text not null references tenants(id),
  question text not null check (char_length(question) between 1 and 300),
  answer text not null check (char_length(answer) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists nabih_lessons_tenant on nabih_lessons (tenant_id, created_at);
alter table nabih_lessons enable row level security;
alter table nabih_lessons force row level security;
drop policy if exists nabih_lessons_all on nabih_lessons;
create policy nabih_lessons_all on nabih_lessons for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, delete on nabih_lessons to wakeel_app;
