-- 096: تشديد أصل القناة (مراجعة 129/130):
-- (1) الإرسال production-shaped بلا أصل محسوم يفشل مغلقًا: بوابة الإرسال ترفض
--     origin-unresolved — لا مسار توافق صامت حول عزل مصدر الإيصال.
-- (2) الربط يلتقط معرّف الصفحة وقت الربط: إعادة ضبط القناة نفسها لصفحة أخرى تحجر
--     إيصالات العمليات القديمة (channel-origin-mismatch).
-- (3) عامل النشر: سياج تزامن — أول عامل يدّعي الحجز تحت القفل؛ المتسابق الآخر
--     يفشل dispatch-in-flight. الادعاء العالق بعد انهيار = تسوية مطلوبة، لا إعادة
--     نشر تلقائية.
alter table outbound_ledger add column if not exists origin_phone_id text;
alter table local_cost_reservations add column if not exists dispatch_claimed boolean not null default false;

drop function if exists bind_outbound_channel(bigint,text);
create function bind_outbound_channel(p_id bigint, p_channel text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; pid text;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 if p_channel is null or p_channel !~ '^[a-z0-9_]{1,40}$'
 or not exists(select 1 from tenant_channels where id=p_channel and tenant_id=t) then
  return jsonb_build_object('error','invalid-channel');
 end if;
 select mc.phone_number_id into pid from channel_meta_config mc where mc.channel_id=p_channel;
 if r.channel_origin is not null then
  if r.channel_origin<>p_channel or r.origin_phone_id is distinct from pid then return jsonb_build_object('error','origin-immutable'); end if;
  return jsonb_build_object('id',r.id,'channelOrigin',r.channel_origin,'originPhoneId',r.origin_phone_id,'duplicate',true,'sendAuthorized',false);
 end if;
 update outbound_ledger set channel_origin=p_channel,origin_phone_id=pid,updated_at=now() where id=r.id;
 insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor)
  values(t,r.id,r.state,r.state,'bind-channel:'||current_setting('app.user_id'));
 return jsonb_build_object('id',r.id,'channelOrigin',p_channel,'originPhoneId',pid,'duplicate',false,'sendAuthorized',false);
end $$;
revoke all on function bind_outbound_channel(bigint,text) from public;
grant execute on function bind_outbound_channel(bigint,text) to wakeel_app;

-- بوابة الإرسال: أصل محسوم إلزامي للإرسال production-shaped
drop function if exists dispatch_gate_local(bigint,text);
create function dispatch_gate_local(p_operation_id bigint, p_lease_token text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); op local_sales_operations%rowtype; g local_cost_grants%rowtype;
 rs local_cost_reservations%rowtype; o outbound_ledger%rowtype; reasons text[]:='{}';
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into op from local_sales_operations where id=p_operation_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 select * into g from local_cost_grants where id=op.grant_id and tenant_id=t for update;
 select * into rs from local_cost_reservations where id=op.reservation_id and tenant_id=t for update;
 select * into o from outbound_ledger where id=op.outbound_id and tenant_id=t for update;
 if g.id is null then reasons:=array_append(reasons,'grant-missing');
 else
  if g.revoked then reasons:=array_append(reasons,'grant-revoked'); end if;
  if g.stopped then reasons:=array_append(reasons,'grant-stopped'); end if;
  if g.revision is distinct from op.grant_revision then reasons:=array_append(reasons,'grant-revision-changed'); end if;
  if clock_timestamp()<g.starts_at or clock_timestamp()>=g.ends_at then reasons:=array_append(reasons,'grant-window-expired'); end if;
  if g.spent::numeric+g.reserved>g.cap then reasons:=array_append(reasons,'budget-overrun'); end if;
 end if;
 if rs.id is null then reasons:=array_append(reasons,'reservation-missing');
 else
  if rs.state<>'held' then reasons:=array_append(reasons,'reservation-not-held'); end if;
  if rs.outcome_uncertain then reasons:=array_append(reasons,'outcome-uncertain'); end if;
  if rs.rate_valid_until<=clock_timestamp() then reasons:=array_append(reasons,'rate-stale'); end if;
 end if;
 if o.id is null then reasons:=array_append(reasons,'outbound-missing');
 else
  if o.channel_origin is null then reasons:=array_append(reasons,'origin-unresolved'); end if;
  if o.state='prepared' then null;
  elsif o.state='leased' and p_lease_token is not null and o.lease_token is not distinct from p_lease_token then null;
  else reasons:=array_append(reasons,'outbound-not-prepared'); end if;
  if g.id is not null and o.destination is distinct from g.recipient_scope then reasons:=array_append(reasons,'destination-scope-drift'); end if;
  if o.hold_reason is not null then reasons:=array_append(reasons,'outbound-held'); end if;
 end if;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event,detail)
  values(t,op.grant_id,op.reservation_id,case when array_length(reasons,1) is null then 'dispatch-gate-passed' else 'dispatch-gate-failed' end,
         jsonb_build_object('operationId',op.id,'reasons',reasons,'reGate',p_lease_token is not null));
 return jsonb_build_object('eligible',array_length(reasons,1) is null,'reasons',reasons,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function dispatch_gate_local(bigint,text) from public;
grant execute on function dispatch_gate_local(bigint,text) to wakeel_app;

-- بوابة النشر + سياج التزامن: p_claim=true يدّعي الحجز ذرّيًا تحت القفل
drop function if exists publish_gate_local(bigint,integer,bigint);
create function publish_gate_local(p_grant bigint, p_revision integer, p_reservation bigint, p_claim boolean default false) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); g local_cost_grants%rowtype; rs local_cost_reservations%rowtype; reasons text[]:='{}';
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 select * into g from local_cost_grants where id=p_grant and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 select * into rs from local_cost_reservations where id=p_reservation and tenant_id=t for update;
 if g.action_class<>'content-publish' then reasons:=array_append(reasons,'wrong-action-class'); end if;
 if g.revoked then reasons:=array_append(reasons,'grant-revoked'); end if;
 if g.stopped then reasons:=array_append(reasons,'grant-stopped'); end if;
 if g.revision is distinct from p_revision then reasons:=array_append(reasons,'grant-revision-changed'); end if;
 if clock_timestamp()<g.starts_at or clock_timestamp()>=g.ends_at then reasons:=array_append(reasons,'grant-window-expired'); end if;
 if g.spent::numeric+g.reserved>g.cap then reasons:=array_append(reasons,'budget-overrun'); end if;
 if rs.id is null then reasons:=array_append(reasons,'reservation-missing');
 else
  if rs.grant_id<>g.id then reasons:=array_append(reasons,'reservation-grant-mismatch'); end if;
  if rs.state<>'held' then reasons:=array_append(reasons,'reservation-not-held'); end if;
  if rs.outcome_uncertain then reasons:=array_append(reasons,'outcome-uncertain'); end if;
  if rs.rate_valid_until<=clock_timestamp() then reasons:=array_append(reasons,'rate-stale'); end if;
  if p_claim and rs.dispatch_claimed then reasons:=array_append(reasons,'dispatch-in-flight'); end if;
 end if;
 if p_claim and array_length(reasons,1) is null then
  update local_cost_reservations set dispatch_claimed=true where id=rs.id;
 end if;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event,detail)
  values(t,g.id,rs.id,case when array_length(reasons,1) is null then 'publish-gate-passed' else 'publish-gate-failed' end,
         jsonb_build_object('reasons',reasons,'claimed',p_claim));
 return jsonb_build_object('eligible',array_length(reasons,1) is null,'reasons',reasons,'currency',g.currency,'scale',g.scale,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function publish_gate_local(bigint,integer,bigint,boolean) from public;
grant execute on function publish_gate_local(bigint,integer,bigint,boolean) to wakeel_app;

-- غلاف القناة بتوقيع سابع p_origin_phone يمرّر معرّف صفحة الوبهوك الموثّق
drop function if exists ingest_receipt_channel(bigint,text,text,text,timestamptz,jsonb);
create or replace function ingest_receipt_channel(p_outbound_id bigint,p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb,p_origin_phone text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true);
begin
 if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 return ingest_receipt_core(t,'channel',p_outbound_id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,p_raw, p_origin_phone);
end $$;
revoke all on function ingest_receipt_channel(bigint,text,text,text,timestamptz,jsonb,text) from public;
grant execute on function ingest_receipt_channel(bigint,text,text,text,timestamptz,jsonb,text) to wakeel_app;

-- النواة بتوقيع تاسع p_origin_phone: إعادة ضبط القناة لصفحة أخرى تحجر إيصالات العمليات القديمة
drop function if exists ingest_receipt_core(text,text,bigint,text,text,text,timestamptz,jsonb);
create or replace function ingest_receipt_core(p_tenant text, p_boundary text, p_outbound_id bigint, p_provider_message_id text, p_recipient_e164 text, p_status text, p_receipt_at timestamptz, p_raw jsonb, p_origin_phone text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=p_tenant; r outbound_ledger%rowtype; h text; cur_rank int; new_rank int;
  actor text:=coalesce(nullif(current_setting('app.user_id',true),''),'channel:'||current_setting('app.channel_id',true));
begin
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$|^psid:[0-9]{1,32}$'
 or p_receipt_at is null or p_raw is null or jsonb_typeof(p_raw)<>'object'
 or octet_length(p_raw::text)>16384 then
  return jsonb_build_object('error','invalid-receipt');
 end if;
 h:=encode(digest(convert_to(p_raw::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_outbound_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 if p_boundary='owner' then perform outbound_owner_boundary();
 elsif p_boundary='channel' then
  if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 else raise exception 'unknown boundary' using errcode='42501'; end if;
 -- أصل القناة (095): إيصال يصل عبر قناة غير قناة العملية يُحجر ولا يمس العملية —
 -- فرادة MID داخل المستأجر ليست برهان عزل بين الصفحات
 if p_boundary='channel' and r.channel_origin is not null
 and (r.channel_origin is distinct from nullif(current_setting('app.channel_id',true),'')
      or (r.origin_phone_id is not null and r.origin_phone_id is distinct from p_origin_phone)) then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','channel-origin-mismatch',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','channel-origin-mismatch','sendAuthorized',false,'localFixture',true);
 end if;
 if exists(select 1 from outbound_receipt_evidence where tenant_id=t and raw_hash=h) then
  return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
 end if;
 if r.provider_message_id is null then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','no-acceptance-recorded',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','no-acceptance-recorded','sendAuthorized',false,'localFixture',true);
 end if;
 if r.provider_message_id<>p_provider_message_id or r.destination<>p_recipient_e164 then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','unmatched-message-or-recipient',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','unmatched-message-or-recipient','sendAuthorized',false,'localFixture',true);
 end if;
 cur_rank:=case r.state when 'accepted' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else null end;
 if cur_rank is null and r.state<>'failed' then
  update outbound_ledger set hold_reason=coalesce(hold_reason,'receipt-on-'||r.state),updated_at=now() where id=r.id;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','invalid-current-state',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','invalid-current-state','sendAuthorized',false,'localFixture',true);
 end if;
 if p_status='failed' then
  if r.state='failed' then
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate',null,p_raw);
   return jsonb_build_object('state','failed','verdict','duplicate','sendAuthorized',false,'localFixture',true);
  end if;
  if cur_rank>=2 then
   update outbound_ledger set hold_reason=coalesce(hold_reason,'conflicting-receipts'),updated_at=now() where id=r.id;
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','failure-after-delivery-evidence',p_raw);
   return jsonb_build_object('state',r.state,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  update outbound_ledger set state='failed',updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,'failed',actor);
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null,p_raw);
  return jsonb_build_object('state','failed','verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 new_rank:=case p_status when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 end;
 if r.state='failed' then
  if new_rank>=2 then
   update outbound_ledger set state=p_status,hold_reason=coalesce(hold_reason,'failure-superseded-by-delivery-evidence'),updated_at=now() where id=r.id;
   insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'failed',p_status,actor);
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','delivery-supersedes-failure',p_raw);
   return jsonb_build_object('state',p_status,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate','kept-failed-state',p_raw);
  return jsonb_build_object('state','failed','verdict','duplicate','conflict',true,'sendAuthorized',false,'localFixture',true);
 end if;
 if new_rank>cur_rank then
  update outbound_ledger set state=p_status,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,p_status,actor);
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null,p_raw);
  return jsonb_build_object('state',p_status,'verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
  values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate',null,p_raw);
 return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function ingest_receipt_core(text,text,bigint,text,text,text,timestamptz,jsonb,text) from public, wakeel_app, wakeel_auth;
