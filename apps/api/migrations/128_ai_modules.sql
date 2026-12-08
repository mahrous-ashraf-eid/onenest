-- Merchant-editable presentation knowledge. No permissions, tools or execution grants.
create table tenant_ai_modules (
 tenant_id text not null references tenants(id) on delete cascade,
 module text not null check(module in ('products','store','shipping','upsell','voice','sales','payment','escalation','faq','studio_analysis','studio_voice','studio_ugc','studio_image')),
 instruction text not null check(char_length(instruction)<=2000),
 updated_at timestamptz not null default now(), primary key(tenant_id,module)
);
alter table tenant_ai_modules enable row level security;
create policy tenant_signed on tenant_ai_modules for all using (
 tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()
) with check(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid());
grant select,insert on tenant_ai_modules to wakeel_app;
grant update(instruction,updated_at) on tenant_ai_modules to wakeel_app;
