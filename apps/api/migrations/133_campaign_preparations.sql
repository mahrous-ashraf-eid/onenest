create table campaign_preparations(id text primary key,tenant_id text not null references tenants(id)on delete cascade,preparation jsonb not null check(jsonb_typeof(preparation)='object'),version integer not null default 1,reviewed_version integer,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create index campaign_preparations_updated on campaign_preparations(tenant_id,updated_at desc,id desc);
alter table campaign_preparations enable row level security;alter table campaign_preparations force row level security;
create policy campaign_preparation_tenant on campaign_preparations for all using(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid())with check(tenant_id=current_setting('app.tenant_id',true)and tenant_ctx_valid());
grant select,insert on campaign_preparations to wakeel_app;grant update(preparation,version,reviewed_version,updated_at)on campaign_preparations to wakeel_app;
