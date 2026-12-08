-- 087: مراجعة 121 — تشغيلة استدلال سُوّيت عمليتها أثناء التوليد تُحفظ سجلًا موسومًا
-- «غير قابلة للتسليم» وبلا نص مسودة: لا تعرض الواجهة مسودة قالت العملية إنها أُهملت.
alter table inference_runs add column if not exists deliverable boolean not null default true;
grant update (deliverable, reply_text) on inference_runs to wakeel_app;
