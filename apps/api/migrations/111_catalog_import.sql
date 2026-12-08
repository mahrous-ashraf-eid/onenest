-- Reviewed local goods CSV import. A preview is actor/session-bound and expires.
create table catalog_imports (
 id text primary key, tenant_id text not null references tenants(id),
 actor_id text not null references users(id), session_hash text not null,
 rows jsonb not null check(jsonb_typeof(rows)='array'),
 expires_at timestamptz not null default (now()+interval '15 minutes'),
 result jsonb, created_at timestamptz not null default now()
);
alter table catalog_imports enable row level security;
alter table catalog_imports force row level security;
create policy catalog_import_actor on catalog_imports for all using (
 tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()
 and actor_id=current_setting('app.user_id',true)
 and session_hash=current_setting('app.session_hash',true)
) with check (
 tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()
 and actor_id=current_setting('app.user_id',true)
 and session_hash=current_setting('app.session_hash',true)
);
grant select,insert on catalog_imports to wakeel_app;
grant update(result) on catalog_imports to wakeel_app;
