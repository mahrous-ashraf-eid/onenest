-- حد تنبيه المخزون لكل منتج يحدده المالك (تعليمات المالك الصوتية 2026-11-22):
-- «الكمية وصلت لـ5 أو 50 — أنا اللي أحددها — يقوم يبعتلي إشعار إن الكمية نقصت».
-- العمود يخزن الحد فقط؛ التنبيه نفسه يُحسب عند كل قراءة (لا حالة معلّمة تتقادم).
alter table products
  add column if not exists low_stock_threshold integer
  check (low_stock_threshold is null or low_stock_threshold >= 0);
