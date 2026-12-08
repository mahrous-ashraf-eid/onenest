-- صندوق وارد محلي بأحداث محاكاة موسومة + دفعات تعويض للاسترداد الآلي
-- لا قناة إرسال صادر للعملاء هنا إطلاقًا: direction يقبل inbound (محاكاة) أو note (ملاحظة داخلية) فقط.

alter table credit_batches drop constraint if exists credit_batches_kind_check;
alter table credit_batches add constraint credit_batches_kind_check check (kind in ('trial','topup','refund'));

create table if not exists conversations (
  id text primary key,
  tenant_id text not null references tenants(id),
  channel text not null check (channel in ('simulated-messenger','simulated-whatsapp')),
  customer_name text not null,
  status text not null default 'open' check (status in ('open','resolved')),
  created_at timestamptz not null default now()
);

create table if not exists inbox_messages (
  id text primary key,
  tenant_id text not null references tenants(id),
  conversation_id text not null references conversations(id),
  direction text not null check (direction in ('inbound','note')),
  body text not null,
  external_event_id text not null,
  suggestion text,
  suggestion_mock boolean,
  created_at timestamptz not null default now(),
  unique (tenant_id, external_event_id)
);

create index if not exists conversations_tenant on conversations (tenant_id, created_at desc);
create index if not exists inbox_messages_conv on inbox_messages (conversation_id, created_at);

alter table conversations enable row level security;
alter table conversations force row level security;
alter table inbox_messages enable row level security;
alter table inbox_messages force row level security;

drop policy if exists conversations_all on conversations;
create policy conversations_all on conversations for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

drop policy if exists inbox_messages_all on inbox_messages;
create policy inbox_messages_all on inbox_messages for all using (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
) with check (
  current_setting('app.is_platform', true) = 'on'
  or tenant_id = current_setting('app.tenant_id', true)
);

grant select, insert, update, delete on conversations to wakeel_app;
grant select, insert, update, delete on inbox_messages to wakeel_app;
