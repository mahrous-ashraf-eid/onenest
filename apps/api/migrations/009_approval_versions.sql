-- الموافقة مرتبطة بنسخة النص بالضبط + تسجيل المعتمِد والوقت
alter table plan_items add column if not exists version integer not null default 1;
alter table plan_items add column if not exists approved_by text;
alter table plan_items add column if not exists approved_at timestamptz;
alter table content_plans add column if not exists approved_by text;
alter table content_plans add column if not exists approved_at timestamptz;
