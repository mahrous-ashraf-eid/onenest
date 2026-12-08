-- 056: مساعد البيع المحادثي — مسودة عرض سعر (quote) حتمية الحساب من صفوف القاعدة.
-- ليست أوردرًا: لا تخصم مخزونًا ولا تنشئ التزامًا؛ تجهّز ملخصًا يعرضه التاجر على المتسوق،
-- والطلب الفعلي يظل عبر مسار القناة/التأكيد المربوط الهوية (039..052) بكامل بواباته.
-- الحقول المالية تُحسب في الخادم من products والشحن المبدئي — أي سعر في نص العميل يُتجاهل.
create table if not exists sales_quotes (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  conversation_id text not null references conversations(id) on delete cascade,
  message_id text not null references inbox_messages(id) on delete cascade,
  product_id text not null,
  qty integer not null check (qty > 0),
  unit_price numeric(10,2) not null,
  shipping numeric(10,2),
  total numeric(10,2),
  missing_fields text[] not null default '{}',
  source text not null default 'sales-assist-mock', -- موسوم: المحلل الحالي mock قوالب
  created_at timestamptz not null default now()
);
create index if not exists sales_quotes_conv on sales_quotes (tenant_id, conversation_id, created_at desc);

alter table sales_quotes enable row level security;
create policy tenant_signed on sales_quotes for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert on sales_quotes to wakeel_app;
