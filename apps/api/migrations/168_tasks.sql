-- Follow-up tasks and call log. Internal only: nothing here contacts a customer.
create table if not exists tasks (
  id text primary key,
  tenant_id text not null references tenants(id),
  kind text not null default 'task' check (kind in ('task','call','followup')),
  title text not null check (char_length(title) between 1 and 200),
  note text not null default '' check (char_length(note) <= 1000),
  due_at timestamptz,
  status text not null default 'open' check (status in ('open','done')),
  urgent boolean not null default false,
  assigned_to text,
  conversation_id text,
  outcome text not null default '' check (char_length(outcome) <= 500),
  created_by text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists tasks_tenant on tasks (tenant_id, status, due_at);
alter table tasks enable row level security;
alter table tasks force row level security;
drop policy if exists tasks_all on tasks;
create policy tasks_all on tasks for all using (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on' or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update, delete on tasks to wakeel_app;
