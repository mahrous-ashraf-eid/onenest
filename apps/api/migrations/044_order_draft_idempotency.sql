-- 044: هوية مسودة الأوردر من العميل (مراجعة 21 — UI): ضغطتا «احسب الملخص»
-- المتتاليتان كانتا تنشئان مسودتين. client_draft_id يجعل إعادة الإرسال تعيد
-- المسودة نفسها (وتُحدَّث ما دامت ملخصًا)، لا أوردرًا جديدًا. اختياري: القناة
-- والمسارات القديمة بلا تغيير.
alter table orders add column if not exists client_draft_id text;
create unique index if not exists orders_tenant_draft_uniq
  on orders (tenant_id, client_draft_id) where client_draft_id is not null;
