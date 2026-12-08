-- أتمتة قواعد الردود: قوالب mock موسومة تُقترح على الوارد المحاكى — لا إرسال للعملاء أبدًا
create table if not exists automation_rules (
  id text primary key,
  tenant_id text not null references tenants(id),
  name text not null,
  match_text text not null,
  reply_template text not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
-- سجل الإطلاق: قاعدة × رسالة مرة واحدة على الأكثر — لا اقتراح مكرر من إعادة تسليم الحدث
create table if not exists automation_fires (
  tenant_id text not null references tenants(id),
  rule_id text not null references automation_rules(id),
  message_id text not null references inbox_messages(id),
  created_at timestamptz not null default now(),
  primary key (rule_id, message_id)
);
alter table automation_rules enable row level security;
alter table automation_rules force row level security;
alter table automation_fires enable row level security;
alter table automation_fires force row level security;
drop policy if exists automation_rules_all on automation_rules;
create policy automation_rules_all on automation_rules for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);
drop policy if exists automation_fires_all on automation_fires;
create policy automation_fires_all on automation_fires for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);
grant select, insert, update, delete on automation_rules to wakeel_app;
grant select, insert, update, delete on automation_fires to wakeel_app;
