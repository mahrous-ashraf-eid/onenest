-- مخطط قاعدة بيانات وكيل — PostgreSQL
-- العزل على مستويين: فحص صلاحيات في طبقة الـ API (404 عبر المستأجرين)
-- وسياسات Row-Level Security في قاعدة البيانات نفسها (دفاع إضافي).

create table if not exists users (
  id text primary key,
  email text unique not null,
  name text not null default '',
  password_hash text not null,
  is_platform_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token text primary key,
  user_id text not null references users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists tenants (
  id text primary key,
  business_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists memberships (
  tenant_id text not null references tenants(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  role text not null check (role in ('owner','member')),
  sections text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

create table if not exists credit_batches (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  points numeric(10,2) not null check (points > 0),
  remaining numeric(10,2) not null check (remaining >= 0),
  kind text not null check (kind in ('trial','topup')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists idempotency_keys (
  tenant_id text not null references tenants(id) on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, key)
);

create table if not exists ledger_entries (
  id bigserial primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  batch_id text references credit_batches(id),
  action_key text not null,
  points numeric(10,2) not null,
  idempotency_key text not null,
  created_at timestamptz not null default now()
);

create table if not exists topups (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  points integer not null check (points in (500,1000,2000,5000)),
  note text not null default '',
  status text not null default 'pending_review' check (status in ('pending_review','approved','rejected')),
  decided_by text references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

-- دوال فحص العضوية بصلاحية المُعرّف ومع تعطيل RLS داخلها:
-- تمنع الاستدعاء الذاتي اللانهائي بين سياسات tenants وmemberships.
create or replace function is_tenant_member(t text, u text) returns boolean
language sql stable security definer set row_security = off as
$$ select exists (select 1 from memberships where tenant_id = t and user_id = u) $$;

create or replace function is_tenant_owner(t text, u text) returns boolean
language sql stable security definer set row_security = off as
$$ select exists (select 1 from memberships where tenant_id = t and user_id = u and role = 'owner') $$;

-- دور التطبيق غير المميز: الـ superuser يتجاوز RLS دائمًا،
-- لذا حركة التطبيق التشغيلية تتصل بدور منفصل (كلمة سر للتطوير المحلي فقط).
do $$
begin
  if not exists (select from pg_roles where rolname = 'wakeel_app') then
    create role wakeel_app login nosuperuser nocreatedb nocreaterole;
  end if;
end $$;
grant usage on schema public to wakeel_app;
grant select, insert, update, delete on all tables in schema public to wakeel_app;
grant usage on all sequences in schema public to wakeel_app;
grant execute on function is_tenant_member(text, text) to wakeel_app;
grant execute on function is_tenant_owner(text, text) to wakeel_app;

-- تفعيل RLS مع FORCE حتى تنطبق على مالك الجدول أيضًا (لا تنطبق على superuser)
alter table tenants enable row level security;
alter table tenants force row level security;
alter table memberships enable row level security;
alter table memberships force row level security;
alter table credit_batches enable row level security;
alter table credit_batches force row level security;
alter table ledger_entries enable row level security;
alter table ledger_entries force row level security;
alter table topups enable row level security;
alter table topups force row level security;
alter table idempotency_keys enable row level security;
alter table idempotency_keys force row level security;

-- سياق الصف: app.user_id / app.tenant_id / app.is_platform تُضبط بـ set local داخل كل معاملة
drop policy if exists tenants_sel on tenants;
create policy tenants_sel on tenants for select using (
  current_setting('app.is_platform', true) = 'on'
  or is_tenant_member(id, current_setting('app.user_id', true))
);

drop policy if exists tenants_ins on tenants;
create policy tenants_ins on tenants for insert with check (
  current_setting('app.is_platform', true) = 'on'
);

drop policy if exists memberships_sel on memberships;
create policy memberships_sel on memberships for select using (
  current_setting('app.is_platform', true) = 'on'
  or user_id = current_setting('app.user_id', true)
  or is_tenant_member(tenant_id, current_setting('app.user_id', true))
);
drop policy if exists memberships_write on memberships;
create policy memberships_write on memberships for all using (
  current_setting('app.is_platform', true) = 'on'
  or is_tenant_owner(tenant_id, current_setting('app.user_id', true))
) with check (
  current_setting('app.is_platform', true) = 'on'
  or is_tenant_owner(tenant_id, current_setting('app.user_id', true))
);

drop policy if exists batches_all on credit_batches;
create policy batches_all on credit_batches for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

drop policy if exists ledger_all on ledger_entries;
create policy ledger_all on ledger_entries for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

drop policy if exists topups_all on topups;
create policy topups_all on topups for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

drop policy if exists idem_all on idempotency_keys;
create policy idem_all on idempotency_keys for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);
