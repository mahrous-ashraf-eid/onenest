-- Scoped merchant tone preferences, never permissions or execution grants.
create table tenant_context_instructions (
 tenant_id text not null references tenants(id) on delete cascade,
 scope text not null check(scope in ('inbox','comments','orders','products','ads','calendar','content','automation','settings','overview','bookings','customers','linking')),
 instruction text not null check(char_length(instruction)<=2000),
 updated_at timestamptz not null default now(), primary key(tenant_id,scope)
);
alter table tenant_context_instructions enable row level security;
create policy tenant_signed on tenant_context_instructions for all using (
 tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()
) with check(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid());
grant select,insert on tenant_context_instructions to wakeel_app;
grant update(instruction,updated_at) on tenant_context_instructions to wakeel_app;
