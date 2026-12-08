-- Merchant-managed local simulation mapping. No provider-verified account/post identity.
create table local_comment_post_products(
 tenant_id text not null references tenants(id),channel text not null check(channel in('simulated-facebook','simulated-instagram')),
 post_ref text not null check(length(post_ref) between 1 and 200),product_id text not null,version integer not null default 1 check(version>0),
 active boolean not null default true,updated_at timestamptz not null default now(),
 primary key(tenant_id,channel,post_ref),foreign key(tenant_id,product_id) references products(tenant_id,id)
);
alter table local_comment_post_products enable row level security;
alter table local_comment_post_products force row level security;
create policy local_comment_mapping_tenant on local_comment_post_products for all using(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()) with check(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid());
grant select,insert on local_comment_post_products to wakeel_app;
grant update(product_id,version,active,updated_at) on local_comment_post_products to wakeel_app;
