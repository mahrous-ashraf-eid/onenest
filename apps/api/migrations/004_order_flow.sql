-- تدفق الأوردر الرسمي: مخزون + ملخص محسوب على الخادم + تأكيد صريح
alter table products add column if not exists stock integer not null default 0 check (stock >= 0);
alter table orders add column if not exists unit_price numeric(10,2);
alter table orders add column if not exists shipping numeric(10,2);
alter table orders add column if not exists total numeric(10,2);
alter table orders add column if not exists summary_at timestamptz;
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('summary','confirmed','shipped','delivered','canceled'));
