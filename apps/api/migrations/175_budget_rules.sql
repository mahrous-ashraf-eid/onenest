create table budget_rules(id text primary key,tenant_id text not null references tenants(id)on delete cascade,rule jsonb not null check(jsonb_typeof(rule)='object'),position integer not null default 0 check(position>=0),version integer not null default 1,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create index budget_rules_order on budget_rules(tenant_id,position,id);
alter table budget_rules enable row level security;alter table budget_rules force row level security;
create policy budget_rule_tenant on budget_rules for all using(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid())with check(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid());
grant select,insert,delete on budget_rules to wakeel_app;grant update(rule,position,version,updated_at)on budget_rules to wakeel_app;
create table automation_prefs(tenant_id text primary key references tenants(id)on delete cascade,prefs jsonb not null check(jsonb_typeof(prefs)='object'),version integer not null default 1,updated_at timestamptz not null default now());
alter table automation_prefs enable row level security;alter table automation_prefs force row level security;
create policy automation_pref_tenant on automation_prefs for all using(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid())with check(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid());
grant select,insert on automation_prefs to wakeel_app;grant update(prefs,version,updated_at)on automation_prefs to wakeel_app;
