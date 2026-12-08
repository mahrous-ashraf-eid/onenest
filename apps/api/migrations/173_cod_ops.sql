-- COD operations: returns (with restock), product cost, courier/tracking/attempts on the order.
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('summary','customer_confirmed','confirmed','shipped','delivered','canceled','returned'));
alter table orders add column if not exists return_reason text check (return_reason is null or return_reason in ('refused','not_reachable','damaged','changed_mind','other'));
alter table orders add column if not exists returned_at timestamptz;
alter table orders add column if not exists restocked boolean;
alter table orders add column if not exists carrier text check (carrier is null or char_length(carrier) <= 40);
alter table orders add column if not exists tracking_no text check (tracking_no is null or char_length(tracking_no) <= 60);
alter table orders add column if not exists delivery_attempts integer not null default 0 check (delivery_attempts between 0 and 20);
alter table products add column if not exists cost numeric(10,2) check (cost is null or cost >= 0);
