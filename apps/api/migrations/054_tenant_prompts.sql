-- 054: موجّهات «نبيه» الافتراضية لكل متجر — نص نظام لوكيل البيع يعدّله التاجر.
-- لا صف عند الإنشاء: القراءة ترجع الافتراضي المنصّي (config.NABIH_DEFAULT_SALES_PROMPT)
-- حتى يحفظ التاجر نسخته؛ أول حفظ ينشئ الصف (upsert). الحذف بكاسكيد مع المتجر.
-- الموجّه مدخل لعقد المزود (system message) — ليس سرًا ولا بيانات اعتماد.
create table if not exists tenant_prompts (
  tenant_id text primary key references tenants(id) on delete cascade,
  sales_system_prompt text not null check (char_length(sales_system_prompt) between 20 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table tenant_prompts enable row level security;
create policy tenant_signed on tenant_prompts for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert on tenant_prompts to wakeel_app;
grant update (sales_system_prompt, updated_at) on tenant_prompts to wakeel_app;
