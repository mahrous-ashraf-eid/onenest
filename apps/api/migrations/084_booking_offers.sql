-- 084: عروض خانات الحجز المحادثية + نسب حجز القناة — يوازي 056/058/059 لمسار الخدمات.
-- العرض لقطة حتمية من محرك الخانات وقت الإنشاء: لا يلتزم بشيء ولا يحجز سعة، والحجز
-- الفعلي يمر بمسار القناة مع إعادة حساب الخانة لحظتها (نفس بوابات الإنشاء اليدوي).
-- النسب على bookings تتبع فقط — العرض لا يفوّض حجزًا أبدًا.
create table if not exists booking_offers (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  conversation_id text not null references conversations(id) on delete cascade,
  message_id text not null references inbox_messages(id) on delete cascade,
  product_id text not null,
  title_snapshot text not null,
  slots jsonb not null default '[]', -- [{startsAt,endsAt,resourceId,remaining}] لقطات معروضة
  missing_fields text[] not null default '{}',
  source text not null default 'booking-assist-mock', -- موسوم: المحلل الحالي mock قوالب
  status text not null default 'open' check (status in ('open','superseded','cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists booking_offers_conv on booking_offers (tenant_id, conversation_id, created_at desc);
-- نفس قيدَي 058: لا ازدواج على نفس الرسالة، وعرض مفتوح واحد لكل محادثة تحت التزامن
create unique index if not exists booking_offers_conv_message_uq on booking_offers (conversation_id, message_id);
create unique index if not exists booking_offers_one_open on booking_offers (conversation_id) where status = 'open';

alter table booking_offers enable row level security;
create policy tenant_signed on booking_offers for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert, update (status) on booking_offers to wakeel_app;

-- نسب الحجز القادم من قناة: مصدر تتبع فقط (يوازي 059 على orders)
alter table bookings add column if not exists source_channel_id text;
alter table bookings add column if not exists source_conversation_id text;
alter table bookings add column if not exists shopper_handle text;
alter table bookings add column if not exists source_offer_id text references booking_offers(id);
create index if not exists bookings_source_offer on bookings (source_offer_id) where source_offer_id is not null;

-- سياسات القناة لمسار حجز القناة (نمط 036): سياق القناة مصداقية مفتاح موقَّع تستخدمه
-- استعلامات الخادم الثابتة فقط — العرض/الحجز/الكتالوج/الجداول/المصادر/المنطقة قراءة،
-- والكتابة حجز واحد عبر قلب الإنشاء ببواباته. لا مسار عميل يقرأ هذه مباشرة.
create policy channel_booking_offers on booking_offers for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_bookings_sel on bookings for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_bookings_ins on bookings for insert with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_products_read on products for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_avail_read on service_availability for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_blackouts_read on service_blackouts for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_resources_read on service_resources for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_tenants_read on tenants for select using (
  id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
