-- 076: قسم التعليقات — تعليقات واردة موسومة بالمحاكاة + مسودات ردود ببوابة بشرية.
-- لا قناة حقيقية هنا: channel يقبل المحاكاتين الموسومتين فقط. "النشر" هنا تعليم
-- سجل محلي (posted) بعد اعتماد المستخدم صراحة — لا يوجد أي إرسال خارجي.
-- المفاتيح المركبة (tenant_id + id) على نمط 010: مرجعية المستأجر تُفحص على
-- مستوى القاعدة حتى لو تجاوز فحص التطبيق.

create table if not exists post_comments (
  id text primary key,
  tenant_id text not null references tenants(id),
  channel text not null check (channel in ('simulated-facebook','simulated-instagram')),
  post_ref text not null,
  commenter_name text not null,
  body text not null,
  status text not null default 'open' check (status in ('open','resolved')),
  external_event_id text not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, external_event_id)
);

create unique index if not exists post_comments_tenant_id_id_uq on post_comments (tenant_id, id);
create index if not exists post_comments_tenant on post_comments (tenant_id, created_at desc);

create table if not exists comment_replies (
  id text primary key,
  tenant_id text not null references tenants(id),
  comment_id text not null,
  body text not null,
  status text not null default 'draft' check (status in ('draft','posted')),
  created_by text not null references users(id),
  created_at timestamptz not null default now(),
  posted_at timestamptz,
  foreign key (tenant_id, comment_id) references post_comments (tenant_id, id)
);

create index if not exists comment_replies_comment on comment_replies (comment_id, created_at);

alter table post_comments enable row level security;
alter table post_comments force row level security;
alter table comment_replies enable row level security;
alter table comment_replies force row level security;

drop policy if exists post_comments_signed on post_comments;
create policy post_comments_signed on post_comments for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists comment_replies_signed on comment_replies;
create policy comment_replies_signed on comment_replies for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

-- إلحاقي: لا delete لدور التطبيق؛ التعليق يُحلّ بحالة والرد يُعلّم بحالة فقط
grant select, insert on post_comments to wakeel_app;
grant update (status) on post_comments to wakeel_app;
grant select, insert on comment_replies to wakeel_app;
grant update (status, posted_at) on comment_replies to wakeel_app;
