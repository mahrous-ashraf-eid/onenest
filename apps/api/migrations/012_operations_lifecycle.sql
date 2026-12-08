-- دورة حياة العمليات المعمّرة: كل خصم ناجح له صف عملية بصمة وحمولة ومبلغ مجمّد ونتيجة.
-- الاسترداد يُحسب من المبلغ المجمّد لا من سعر اليوم، وإعادة التشغيل تسترجع النتيجة المخزنة.
create table if not exists operations (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  kind text not null,
  idempotency_key text not null,
  payload_hash text,
  status text not null check (status in ('charged','completed','failed_refunded','failed_suspended')),
  charged_points numeric(12,2) not null,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (tenant_id, idempotency_key)
);
alter table operations enable row level security;
alter table operations force row level security;
drop policy if exists operations_all on operations;
create policy operations_all on operations for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

-- منح دور التطبيق: كتابة/قراءة دورة الحياة بلا حذف (السجل معمّر)
grant select, insert, update on operations to wakeel_app;
