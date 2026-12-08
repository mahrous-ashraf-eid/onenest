-- 091: إدخال إيصالات الحالة من وبهوك القناة الموقَّع (P3). حتى الآن كان
-- ingest_receipt_local مقصورًا على جلسة مالك حية (تمرين محلي)؛ الوبهوك الموقَّع
-- هو مصدر الإيصال الفعلي. النواة تُستخرج كما هي حرفيًا في ingest_receipt_core
-- (بلا أي منحة مباشرة)، ولكل مسار غلافه: المالك يتحقق بـ outbound_owner_boundary،
-- والقناة بـ tenant_channel_ctx_valid — وإعادة التحقق بعد انتظار القفل محفوظة في
-- المسارين (إيقاف القناة المرتكب قبل الحدّ يكسب). الإيصال اليتيم (معرّف رسالة
-- مزوّد لا عملية له) يُحجر كدليل بلا outbound_id، idempotent بالبصمة.
create or replace function ingest_receipt_core(p_tenant text, p_boundary text, p_outbound_id bigint, p_provider_message_id text, p_recipient_e164 text, p_status text, p_receipt_at timestamptz, p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=p_tenant; r outbound_ledger%rowtype; h text; cur_rank int; new_rank int;
  actor text:=coalesce(nullif(current_setting('app.user_id',true),''),'channel:'||current_setting('app.channel_id',true));
begin
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$'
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
revoke all on function ingest_receipt_core(text,text,bigint,text,text,text,timestamptz,jsonb) from public, wakeel_app, wakeel_auth;

-- غلاف المالك: نفس عقد ingest_receipt_local حرفيًا، يفوّض للنواة بعد تحقق الجلسة
create or replace function ingest_receipt_local(p_outbound_id bigint,p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();
begin
 return ingest_receipt_core(t,'owner',p_outbound_id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,p_raw);
end $$;
revoke all on function ingest_receipt_local(bigint,text,text,text,timestamptz,jsonb) from public;
grant execute on function ingest_receipt_local(bigint,text,text,text,timestamptz,jsonb) to wakeel_app;

-- غلاف القناة: إيصالات الوبهوك الموقَّع. صلاحية القناة لحظية (الإيقاف يسري فورًا).
create or replace function ingest_receipt_channel(p_outbound_id bigint,p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true);
begin
 if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 return ingest_receipt_core(t,'channel',p_outbound_id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,p_raw);
end $$;
revoke all on function ingest_receipt_channel(bigint,text,text,text,timestamptz,jsonb) from public;
grant execute on function ingest_receipt_channel(bigint,text,text,text,timestamptz,jsonb) to wakeel_app;

-- الإيصال اليتيم: معرّف مزوّد لا يطابق أي عملية مسجلة — يُحجر كدليل بلا لمس للسجل
create or replace function ingest_receipt_orphan_channel(p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true); h text;
begin
 if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$'
 or p_receipt_at is null or p_raw is null or jsonb_typeof(p_raw)<>'object'
 or octet_length(p_raw::text)>16384 then
  return jsonb_build_object('error','invalid-receipt');
 end if;
 h:=encode(digest(convert_to(p_raw::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 if exists(select 1 from outbound_receipt_evidence where tenant_id=t and raw_hash=h) then
  return jsonb_build_object('verdict','duplicate','sendAuthorized',false,'localFixture',true);
 end if;
 insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
  values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','unknown-provider-message',p_raw);
 return jsonb_build_object('verdict','held','reason','unknown-provider-message','sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function ingest_receipt_orphan_channel(text,text,text,timestamptz,jsonb) from public;
grant execute on function ingest_receipt_orphan_channel(text,text,text,timestamptz,jsonb) to wakeel_app;

-- بحث العملية بمعرّف رسالة المزوّد داخل المستأجر (جدول السجل function-only)
create or replace function find_outbound_by_mid(p_provider_message_id text) returns bigint
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true); o bigint;
begin
 if not tenant_channel_ctx_valid() and not tenant_ctx_valid() then raise exception 'signed context required' using errcode='42501'; end if;
 select id into o from outbound_ledger where tenant_id=t and provider_message_id=p_provider_message_id;
 return o;
end $$;
revoke all on function find_outbound_by_mid(text) from public;
grant execute on function find_outbound_by_mid(text) to wakeel_app;
