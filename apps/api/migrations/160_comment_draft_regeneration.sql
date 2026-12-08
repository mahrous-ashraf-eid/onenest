-- Old drafts retained, never silently overwritten or posted by regeneration.
alter table comment_replies add column superseded boolean not null default false;
alter table comment_replies add column generation_key text;
create unique index comment_reply_generation on comment_replies(tenant_id,comment_id,reply_kind,generation_key) where generation_key is not null;
grant update(superseded) on comment_replies to wakeel_app;
