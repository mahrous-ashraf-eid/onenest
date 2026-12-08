-- 085: سجل جولات الاستدلال (P1) — append-only audit لكل تشغيلة منسق الاستدلال.
-- المسودة داخلية للتاجر فقط: لا إرسال ولا خصم مخزون ولا إنشاء أوردر/حجز هنا.
-- نص المسودة يُحجب (NULL) عند فشل الحارس — المسجل حينها escalate + سبب الفحص فقط.
create table if not exists inference_runs (
  id text primary key,
  tenant_id text not null references tenants(id) on delete cascade,
  conversation_id text not null,
  trigger_message_id text not null,
  provider text not null,
  is_mock boolean not null default true,
  action text not null check (action in ('reply','quote_draft','booking_offer','escalate')),
  reply_text text,
  action_payload jsonb not null default '{}',
  guard_result text,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key),
  foreign key (tenant_id, conversation_id) references conversations (tenant_id, id) on delete cascade
);
create index if not exists inference_runs_conv on inference_runs (tenant_id, conversation_id, created_at desc);

alter table inference_runs enable row level security;
alter table inference_runs force row level security;
create policy tenant_signed on inference_runs for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert on inference_runs to wakeel_app;
