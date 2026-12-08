-- 107: سجل عرض خانة الحجز على المتسوق (يوازي channel_terms_presentations للأوردرات).
-- الموافقة على حجز تُقاس على بصمة العرض المعروض فعلًا (عرض + خانة + مورد + سعر +
-- مدة)، لا على استدلال حي لحظة التأكيد. إلحاقي: لا تحديث ولا حذف لدور التطبيق —
-- تقادم العرض أو الخانة يفرض عرضًا جديدًا بصف جديد. adapter محصور في المحاكاة.
create table booking_presentations (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  conversation_id text not null references conversations(id) on delete cascade,
  offer_id text not null references booking_offers(id) on delete cascade,
  channel_id text not null references tenant_channels(id) on delete cascade,
  shopper_handle text,
  starts_at timestamptz not null,
  resource_id text,
  fingerprint text not null,
  price numeric(12,2),
  duration_minutes int,
  adapter text not null default 'mock-adapter' check (adapter = 'mock-adapter'),
  created_at timestamptz not null default now()
);
create index booking_presentations_conv on booking_presentations(tenant_id, conversation_id, created_at desc);
create index booking_presentations_offer on booking_presentations(tenant_id, offer_id, created_at desc);
alter table booking_presentations enable row level security;
alter table booking_presentations force row level security;
create policy tenant_signed on booking_presentations for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
create policy channel_inbox on booking_presentations for all using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
) with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
-- إلحاقي: العروض سجل وقائع — لا update ولا delete لدور التطبيق
grant select, insert on booking_presentations to wakeel_app;
-- بصمة العرض: تحدد بدقة ما وافق عليه المتسوق
create or replace function booking_presentation_fingerprint(p_offer_id text, p_starts_at timestamptz, p_resource_id text, p_product_id text, p_price numeric, p_duration int)
returns text language sql immutable as
$$ select encode(sha256(convert_to(coalesce(p_offer_id,'') || '|' || coalesce(p_starts_at::text,'') || '|' || coalesce(p_resource_id,'') || '|' || coalesce(p_product_id,'') || '|' || coalesce(p_price::text,'') || '|' || coalesce(p_duration::text,''), 'utf8')), 'hex') $$;
revoke all on function booking_presentation_fingerprint(text, timestamptz, text, text, numeric, int) from public;
grant execute on function booking_presentation_fingerprint(text, timestamptz, text, text, numeric, int) to wakeel_app;
