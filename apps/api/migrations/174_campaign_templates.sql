create table campaign_templates(id text primary key,tenant_id text not null references tenants(id)on delete cascade,template jsonb not null check(jsonb_typeof(template)='object'),version integer not null default 1,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create index campaign_templates_updated on campaign_templates(tenant_id,updated_at desc,id desc);
alter table campaign_templates enable row level security;alter table campaign_templates force row level security;
create policy campaign_template_tenant on campaign_templates for all using(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid())with check(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid());
grant select,insert,delete on campaign_templates to wakeel_app;grant update(template,version,updated_at)on campaign_templates to wakeel_app;
