-- 077: نطاق قواعد الأتمتة + إسناد المنشئ + مسودات ردود التعليقات الآلية.
-- الحد الأمني: التنفيذ (إنشاء مسودة آلية) يفحص صلاحية منشئ القاعدة الحالية على قسم
-- comments لحظة الإطلاق — إدارة القاعدة (قسم automation) لا تكفي للتنفيذ، وفقدان
-- المنشئ لصلاحية القسم يوقف إطلاق قاعدته بلا تسجيل إطلاق. لا نشر آلي أبدًا:
-- الأتمتة تُنشئ مسودة فقط، والاعتماد فعل بشري صريح.

alter table automation_rules add column if not exists scope text not null default 'inbox';
alter table automation_rules drop constraint if exists automation_rules_scope_check;
alter table automation_rules add constraint automation_rules_scope_check check (scope in ('inbox','comments'));
alter table automation_rules add column if not exists created_by text references users(id);
alter table comment_replies add column if not exists auto boolean not null default false;

-- سجل إطلاق قواعد التعليقات: قاعدة × تعليق مرة واحدة على الأكثر
create table if not exists comment_automation_fires (
  tenant_id text not null references tenants(id),
  rule_id text not null references automation_rules(id),
  comment_id text not null,
  created_at timestamptz not null default now(),
  primary key (rule_id, comment_id),
  foreign key (tenant_id, comment_id) references post_comments (tenant_id, id)
);

alter table comment_automation_fires enable row level security;
alter table comment_automation_fires force row level security;
drop policy if exists comment_automation_fires_signed on comment_automation_fires;
create policy comment_automation_fires_signed on comment_automation_fires for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

-- إلحاقي: لا delete لدور التطبيق
grant select, insert on comment_automation_fires to wakeel_app;
