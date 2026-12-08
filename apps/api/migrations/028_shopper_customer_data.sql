-- بيانات العميل في طلب المحاكاة (تعليمات المالك الصوتية 2026-11-22):
-- لا طلب مؤكد بلا اسم وهاتف متحقق (11 رقمًا) وعنوان وطريقة دفع مختارة.
alter table sf_orders
  add column if not exists customer_name text,
  add column if not exists customer_phone text,
  add column if not exists payment_method text;
