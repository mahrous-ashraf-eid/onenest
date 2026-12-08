-- عدم التكرار يربط محتوى الطلب ويحتفظ بنتيجة العملية
alter table idempotency_keys add column if not exists payload_hash text;
alter table idempotency_keys add column if not exists outcome text check (outcome in ('charged','refunded'));
