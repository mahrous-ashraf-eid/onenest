-- 089: مراجعة 123 — القمع بالزوج وحده يخفي تعارضًا جديدًا ماديًا: حسم قديم على فترة
-- قديمة لا يجيز فترة مُغيَّرة. كل بند يسجّل فترة الحدث التي أُثير عليها/حُسم عليها؛
-- القمع فقط إن طابقت الفترة الحالية فترة الحسم، والفترة المُغيَّرة المتداخلة تفتح بندًا
-- جديدًا. البنود التاريخية تبقى للتدقيق؛ القيد الفريد يصبح على البنود المفتوحة فقط.
alter table booking_reconciliation add column if not exists event_starts_at timestamptz;
alter table booking_reconciliation add column if not exists event_ends_at timestamptz;
update booking_reconciliation r set event_starts_at = e.starts_at, event_ends_at = e.ends_at
  from external_busy_events e where e.id = r.busy_event_id and r.event_starts_at is null;
alter table booking_reconciliation drop constraint if exists booking_reconciliation_booking_id_busy_event_id_key;
create unique index if not exists booking_reconciliation_open_pair
  on booking_reconciliation (booking_id, busy_event_id) where status = 'open';
grant update (event_starts_at, event_ends_at) on booking_reconciliation to wakeel_app;
