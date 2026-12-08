-- Ordered comment drafts only. No provider delivery or automatic posting.
create table tenant_comment_workflow (
 tenant_id text primary key references tenants(id) on delete cascade,
 enabled boolean not null default false,
 rules jsonb not null default '[]'::jsonb check(jsonb_typeof(rules)='array'),
 version integer not null default 0,
 updated_at timestamptz not null default now()
);
alter table tenant_comment_workflow enable row level security;
alter table tenant_comment_workflow force row level security;
create policy tenant_signed on tenant_comment_workflow for all using(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid()) with check(tenant_id=current_setting('app.tenant_id',true) and tenant_ctx_valid());
grant select,insert on tenant_comment_workflow to wakeel_app;
grant update(enabled,rules,version,updated_at) on tenant_comment_workflow to wakeel_app;
alter table post_comments add column is_top_level boolean not null default true;
alter table comment_replies add column reply_kind text not null default 'public' check(reply_kind in ('public','private'));
alter table comment_replies add column available_at timestamptz not null default now();
alter table comment_replies add column source_rule text;
