-- 088: مراجعة 122 — الاستيراد بلغة اللقطة الكاملة لكل مصدر: الحدث المحذوف من الملف
-- أو الملغى يُزال حجبه (removed_at، لا حذف صف — التدقيق والبنود المحسومة تبقى)،
-- وتغيّر توقيت الحدث يُحدّث الفترة ويعيد تقييم بنوده المفتوحة.
alter table external_busy_events add column if not exists removed_at timestamptz;
grant update (starts_at, ends_at, summary, removed_at) on external_busy_events to wakeel_app;
