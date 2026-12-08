-- 031: دورة حياة إشعار نقص المخزون داخل التطبيق + إغلاق أوراكل العضوية.
--
-- 1) stock_alert_events: سجل أحداث إلحاقي (لا حذف). الحدث يُفتح كسولًا عند قراءة المالك
--    للتنبيهات عندما يتحقق الشرط (stock <= low_stock_threshold) ولا يوجد حدث مفتوح،
--    ويُغلق (resolved_at) عندما يزول الشرط (إعادة تخزين، تغيير الحد، إيقاف المنتج).
--    التكرار مشروع: كل عبور جديد بعد إغلاق يفتح حدثًا جديدًا.
--    لا قناة إرسال خارجية هنا — إشعار داخل لوحة المالك فقط (لا منحة إرسال).
create table if not exists stock_alert_events (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  product_id text not null,
  opened_at timestamptz not null default now(),
  new_stock integer not null,
  threshold integer not null,
  read_at timestamptz,
  resolved_at timestamptz,
  foreign key (tenant_id, product_id) references products (tenant_id, id) on delete cascade
);
-- حدث مفتوح واحد لكل منتج — يمنع الازدواج حتى مع قراءتين متزامنتين
create unique index if not exists stock_alert_one_open
  on stock_alert_events (tenant_id, product_id) where resolved_at is null;
create index if not exists stock_alert_tenant_open
  on stock_alert_events (tenant_id, opened_at desc) where resolved_at is null;

alter table stock_alert_events enable row level security;
create policy tenant_signed on stock_alert_events for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
-- إلحاقي: لا delete لدور التطبيق؛ update على عمودي دورة الحياة فقط
grant select, insert on stock_alert_events to wakeel_app;
grant update (read_at, resolved_at) on stock_alert_events to wakeel_app;

-- 2) أوراكل العضوية مغلق (بقية مراجعة الجولة الخامسة): الدالتان كانتا تجيبان عن أي
--    (tenant, user) معلومين لأي متصل يملك EXECUTE. الآن لا إجابة إلا عن مستخدم
--    الجلسة الحالية نفسه (app.user_id المربوط بجلسة حية عبر session_user_valid في
--    السياسات). الاستخدام الوحيد هو السياسات التي تمرر app.user_id أصلًا، فلا يتغير
--    سلوكها؛ الاستعلام المباشر عن معرفات الغير يعود false دائمًا.
create or replace function is_tenant_member(t text, u text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp set row_security = off as $$
begin
  if u is distinct from current_setting('app.user_id', true) then return false; end if;
  return exists (select 1 from memberships where tenant_id = t and user_id = u);
end $$;

create or replace function is_tenant_owner(t text, u text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp set row_security = off as $$
begin
  if u is distinct from current_setting('app.user_id', true) then return false; end if;
  return exists (select 1 from memberships where tenant_id = t and user_id = u and role = 'owner');
end $$;
