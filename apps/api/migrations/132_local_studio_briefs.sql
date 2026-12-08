create table studio_briefs(
 id text primary key,tenant_id text not null references tenants(id) on delete cascade,
 brief jsonb not null check(jsonb_typeof(brief)='object'),
 outputs jsonb not null default '{}' check(jsonb_typeof(outputs)='object'),
 approved_stages jsonb not null default '[]' check(jsonb_typeof(approved_stages)='array'),
 version integer not null default 1,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create index studio_briefs_tenant_updated on studio_briefs(tenant_id,updated_at desc,id desc);
alter table studio_briefs enable row level security;alter table studio_briefs force row level security;
create policy studio_tenant on studio_briefs for all using(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid())with check(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid());
grant select,insert on studio_briefs to wakeel_app;
grant update(brief,outputs,approved_stages,version,updated_at)on studio_briefs to wakeel_app;
