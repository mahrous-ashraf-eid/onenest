-- 090: مراجعة 124 — الإغلاق الآلي ليس حسمًا من التاجر: بند أُغلق آليًا (ابتعاد/حذف)
-- يجب أن يعود للظهور عند عودة نفس التعارض؛ الحسم التجاري وحده يقمع، وعلى وقائع
-- التعارض كاملة (فترة الحدث وفترة الحجز معًا) — تحرّك الحجز منذ الحسم يجعله تعارضًا
-- جديدًا. الفترات تُسجّل عند إثارة البند ولا تُغيَّر عند الإغلاق.
alter table booking_reconciliation add column if not exists booking_starts_at timestamptz;
alter table booking_reconciliation add column if not exists booking_ends_at timestamptz;
alter table booking_reconciliation add column if not exists resolved_by text check (resolved_by in ('merchant','system'));
update booking_reconciliation r set booking_starts_at = b.starts_at, booking_ends_at = b.ends_at
  from bookings b where b.id = r.booking_id and b.tenant_id = r.tenant_id and r.booking_starts_at is null;
update booking_reconciliation set resolved_by = 'system' where status <> 'open' and resolved_by is null and resolution_note like 'أُغلق آليًا%';
update booking_reconciliation set resolved_by = 'merchant' where status <> 'open' and resolved_by is null;
grant update (booking_starts_at, booking_ends_at, resolved_by) on booking_reconciliation to wakeel_app;
