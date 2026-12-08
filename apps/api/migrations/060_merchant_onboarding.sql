-- 060: حالة تهيئة التاجر (فجوة 5 من وثيقة المتطلبات المسائية: «تهيئة (onboarding)» بعد التسجيل).
-- النموذج مقصودًا هجين:
--   * خطوات مشتقة من البيانات الفعلية (منتج موجود، حد تنبيه، موجّه محفوظ، بيانات تحويل، قناة نشطة)
--     لا يقبل التطبيق تأكيدها يدويًا — التأكيد لا يزوّر واقعًا.
--   * تأكيدان صريحان مسجلان هنا (مراجعة بيانات المتجر، فهم حد مسودات العروض) مع توقيتهما.
-- الإكمال إرشاد واجهة فقط ولا يبوّب أي ميزة؛ dismissed_at يخفي اللافتة بلا محو للتقدم.
-- لا صف عند التسجيل: القراءة تعامل الغياب كتقدم صفري؛ أول تأكيد/إخفاء ينشئ الصف (upsert).
create table if not exists tenant_onboarding (
  tenant_id text primary key references tenants(id) on delete cascade,
  confirmations jsonb not null default '{}'::jsonb check (jsonb_typeof(confirmations) = 'object'),
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table tenant_onboarding enable row level security;
alter table tenant_onboarding force row level security;
create policy tenant_signed on tenant_onboarding for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert on tenant_onboarding to wakeel_app;
grant update (confirmations, dismissed_at, updated_at) on tenant_onboarding to wakeel_app;
