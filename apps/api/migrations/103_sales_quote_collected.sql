-- الجولة 148: تجميع الحقول الناقصة عبر أدوار المحادثة — قيم ملتقطة حتميًا (mock
-- موسوم) من رسائل العميل اللاحقة لرسالة الزناد. ليست إذنًا بأي إنشاء؛ الأوردر
-- يمر ببواباته المستقلة عند التحقيق.
alter table sales_quotes add column if not exists collected jsonb not null default '{}';
-- منح بمستوى العمود بنفس نمط 058 (update (status) فقط سابقًا): المجمع يحدّث حقول
-- التجميع والشحن/الإجمالي المعاد حسابهما خادميًا؛ الحالة تبقى بمنحها المنفصل.
grant update (missing_fields, collected, shipping, total) on sales_quotes to wakeel_app;
