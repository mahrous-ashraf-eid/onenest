-- 036: قنوات ويبهوك واردة حقيقية — أول مسار تكامل فعلي بلا اعتمادات خارجية.
-- كل قناة لها مفتاح سري يُعرض مرة واحدة عند الإنشاء ويُحفظ هاشه فقط؛ المفتاح
-- نفسه هو التفويض (يُرسل في ترويسة x-channel-key على /api/channels/:id/inbound).
--
-- النموذج يوازي 029 مع فارق جوهري: سياق القناة لا يتنكر كجلسة مستخدم.
-- tenant_ctx_valid يبقى مربوطًا بالجلسة الحية والعضوية كما صححت 029، والقناة
-- تحصل على مسار صلاحية مستقل: tenant_channel_ctx_valid يتحقق لحظيًا من حالة
-- القناة (الإيقاف يسري فورًا حتى مع توقيع مُسرب) ومن توقيع مربوط بالقناة
-- والمستأجر معًا: hmac('channel:' || channel_id || ':' || tenant_id) — لا
-- يُزرع على قناة أخرى ولا مستأجر آخر. وسياسات القناة مقصورة على جداول
-- الوارد (conversations/inbox_messages/automation_rules قراءة/automation_fires):
-- مفتاح قناة مُسرب لا يلمس منتجات ولا أوردرات ولا رصيدًا.
-- قناة المحادثة تتسع لـ webhook الحقيقية بجانب المحاكاتين الموسومتين
alter table conversations drop constraint if exists conversations_channel_check;
alter table conversations add constraint conversations_channel_check
  check (channel in ('simulated-messenger', 'simulated-whatsapp', 'webhook'));

create table if not exists tenant_channels (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  kind text not null default 'webhook-inbound' check (kind in ('webhook-inbound')),
  name text not null,
  secret_hash text not null,
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table tenant_channels enable row level security;
alter table tenant_channels force row level security;
create policy tenant_signed on tenant_channels for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
-- إلحاقي: لا delete لدور التطبيق؛ الإيقاف عبر عمودي الحالة فقط، والهاش لا يُقرأ
grant select, insert on tenant_channels to wakeel_app;
grant update (status, revoked_at) on tenant_channels to wakeel_app;

-- صلاحية سياق القناة الحالية: قناة فعالة + توقيع قناة/مستأجر صحيح، بلا أي جلسة.
create or replace function tenant_channel_ctx_valid() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  select tenant_id into t from tenant_channels
   where id = current_setting('app.channel_id', true) and status = 'active';
  if not found then return false; end if;
  if t is distinct from current_setting('app.tenant_id', true) then return false; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return current_setting('app.tenant_sig', true) is not null
     and current_setting('app.tenant_sig', true) =
         encode(hmac('channel:' || current_setting('app.channel_id', true) || ':' || t, s, 'sha256'), 'hex');
end;
$$;
revoke all on function tenant_channel_ctx_valid() from public;
grant execute on function tenant_channel_ctx_valid() to wakeel_app, wakeel_auth, wakeel_platform;

-- إصدار سياق قناة: مفتاح صحيح + قناة فعالة ⇒ توقيع قناة/مستأجر. دور المصادقة فقط.
create or replace function issue_channel_context(p_channel_id text, p_key text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_channel_context: role not authorized'; end if;
  perform set_config('app.is_platform', 'on', true);
  select tenant_id into t from tenant_channels
  where id = p_channel_id and status = 'active'
    and secret_hash = encode(digest(p_key, 'sha256'), 'hex');
  if not found then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  -- المعرف لا يحوي «:» (بادئة_hex) والتوقيع hex خالص — الدمج آمن
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_channel_context(text, text) from public;
grant execute on function issue_channel_context(text, text) to wakeel_auth;

-- سياسات نطاق القناة: جداول الوارد فقط. تُضاف فوق tenant_signed (السياسات تُدمج بـ OR).
create policy channel_inbox on conversations for all using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
) with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_inbox on inbox_messages for all using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
) with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_rules_read on automation_rules for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_fires on automation_fires for all using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
) with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
