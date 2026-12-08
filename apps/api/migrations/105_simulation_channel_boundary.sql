-- 105: تضييق حدود تفويض 104 + سجل «عرض الشروط على المتسوق».
--
-- (1) القصد من 104 كان عبارة اختبار تركيبية عبر القلب القائم، لا امتيازًا واسعًا
--     لانتحال حركة قناة/متسوق حقيقيين. القنوات تتمايز الآن: webhook-inbound
--     (ويبهوك حقيقي بمفتاحه) وlocal-simulation (تركيبة محلية موسومة يُنشئها
--     التاجر صراحة). الإصدار الداخلي يقتصر على local-simulation — قناة حقيقية
--     لا يمكن سكّ سياقها داخليًا أبدًا حتى بمعرفة المنصة.
alter table tenant_channels drop constraint if exists tenant_channels_kind_check;
alter table tenant_channels add constraint tenant_channels_kind_check
  check (kind in ('webhook-inbound', 'store-webhook', 'local-simulation'));

create or replace function issue_channel_context_internal(p_channel_id text, p_tenant_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_channel_context_internal: role not authorized'; end if;
  perform set_config('app.is_platform', 'on', true);
  -- 105: قنوات المحاكاة الموسومة فقط — القنوات الحقيقية تصادق بسرها عبر
  -- issue_channel_context كما كانت، ولا طريق داخلي لها إطلاقًا
  select tenant_id into t from tenant_channels
   where id = p_channel_id and status = 'active' and kind = 'local-simulation';
  if not found then return null; end if;
  if t is distinct from p_tenant_id then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_channel_context_internal(text, text) from public;
grant execute on function issue_channel_context_internal(text, text) to wakeel_auth;

-- (2) عرض الشروط: سجل حتمي أن ملخصًا بعينه (بصمة + إجمالي) عُرض على متسوق
--     المحادثة قبل طلب موافقته. الموافقة تُقاس على البصمة المعروضة فعلًا لا على
--     جلب حي لحظة التأكيد — تغيّر الشروط بعد العرض يجعل الموافقة القديمة
--     متقادمة (409 staleTerms) ويفرض إعادة عرض. adapter محصور في المحاكاة:
--     لا تمثيل لعرض قناة حقيقية لم يحدث.
create table channel_terms_presentations (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  conversation_id text not null references conversations(id) on delete cascade,
  order_id text not null references orders(id) on delete cascade,
  channel_id text not null references tenant_channels(id) on delete cascade,
  shopper_handle text,
  terms_fingerprint text not null,
  total numeric(12,2) not null,
  adapter text not null default 'mock-adapter' check (adapter = 'mock-adapter'),
  created_at timestamptz not null default now()
);
create index channel_terms_presentations_order on channel_terms_presentations(tenant_id, order_id, created_at desc);
alter table channel_terms_presentations enable row level security;
alter table channel_terms_presentations force row level security;
create policy tenant_signed on channel_terms_presentations for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
create policy channel_inbox on channel_terms_presentations for all using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
) with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
-- إلحاقي: العروض سجل وقائع — لا update ولا delete لدور التطبيق
grant select, insert on channel_terms_presentations to wakeel_app;
