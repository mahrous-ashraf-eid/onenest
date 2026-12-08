-- 092: متغيّر ماسنجر للمحوّل المحلي (P3). هوية ماسنجر PSID (رقمية نطاق-الصفحة) ليست
-- هاتفًا: وجهة السجل تتسع لـ psid:<digits> بجانب +E164، والإيصالات تقبل الصيغتين.
-- لا تخمين هوية: PSID يُسجَّل كما هو موسومًا، وإيصال read بالـ watermark بلا
-- مطابقة رسائل يبقى غير مدعوم صراحةً في هذه الشريحة.
alter table channel_meta_config add column if not exists platform text not null default 'whatsapp';
alter table channel_meta_config drop constraint if exists channel_meta_config_platform_check;
alter table channel_meta_config add constraint channel_meta_config_platform_check check (platform in ('whatsapp','messenger'));

-- إسقاط التوقيع الرباعي القديم: التوقيع الخماسي بافتراضي p_platform يحل محله بالكامل
drop function if exists set_channel_meta_config(text, text, text, text);

create or replace function set_channel_meta_config(
  p_channel_id text, p_phone_number_id text, p_verify_token text, p_app_secret text, p_platform text default 'whatsapp'
) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'set_channel_meta_config: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'set_channel_meta_config: owner session required' using errcode = '42501';
  end if;
  if not exists (select 1 from tenant_channels where id = p_channel_id and tenant_id = v_tenant and status = 'active') then
    return json_build_object('error', 'قناة غير موجودة');
  end if;
  if p_phone_number_id is null or p_phone_number_id !~ '^[0-9]{5,20}$' then
    return json_build_object('error', 'معرّف رقم الهاتف/الصفحة من Meta أرقام فقط');
  end if;
  if p_verify_token is null or length(p_verify_token) < 16 or length(p_verify_token) > 200 then
    return json_build_object('error', 'رمز التحقق 16 حرفًا على الأقل');
  end if;
  if p_app_secret is null or length(p_app_secret) < 16 or length(p_app_secret) > 200 then
    return json_build_object('error', 'سرّ التطبيق 16 حرفًا على الأقل');
  end if;
  if p_platform is null or p_platform not in ('whatsapp','messenger') then
    return json_build_object('error', 'المنصة whatsapp أو messenger فقط');
  end if;
  insert into channel_meta_config (channel_id, phone_number_id, verify_token, app_secret, platform)
  values (p_channel_id, p_phone_number_id, p_verify_token, p_app_secret, p_platform)
  on conflict (channel_id) do update
    set phone_number_id = excluded.phone_number_id, verify_token = excluded.verify_token,
        app_secret = excluded.app_secret, platform = excluded.platform, updated_at = now();
  return json_build_object('ok', true);
end $$;
revoke all on function set_channel_meta_config(text, text, text, text, text) from public;
grant execute on function set_channel_meta_config(text, text, text, text, text) to wakeel_app;

create or replace function get_channel_meta_config(p_channel_id text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'get_channel_meta_config: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  return (select json_build_object('phoneNumberId', mc.phone_number_id, 'verifyToken', mc.verify_token, 'appSecret', mc.app_secret, 'platform', mc.platform)
            from channel_meta_config mc join tenant_channels ch on ch.id = mc.channel_id
           where mc.channel_id = p_channel_id and ch.status = 'active');
end $$;
revoke all on function get_channel_meta_config(text) from public;
grant execute on function get_channel_meta_config(text) to wakeel_auth;

-- توسيع الوجهة: psid:<digits> مقبولة بجانب +E164 (هوية ماسنجر نطاق-الصفحة)
create or replace function prepare_outbound(p_key text,p_destination text,p_content jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; f text;
begin
 if p_key is null or length(p_key) not between 1 and 120 or p_destination is null
 or p_destination !~ '^\+[1-9][0-9]{6,14}$|^psid:[0-9]{1,32}$' or p_content is null or jsonb_typeof(p_content)<>'object'
 or (select count(*) from jsonb_object_keys(case when jsonb_typeof(p_content)='object' then p_content else '{}'::jsonb end))<>1 or jsonb_typeof(p_content->'text') is distinct from 'string'
 or length(p_content->>'text') not between 1 and 4096 or btrim(p_content->>'text')='' then
  return jsonb_build_object('error','invalid-envelope');
 end if;
 f:=encode(digest(convert_to(jsonb_build_array(p_destination,p_content)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 perform outbound_owner_boundary();
 select * into r from outbound_ledger where tenant_id=t and intent_key=p_key;
 if found then
  if r.fingerprint<>f then return jsonb_build_object('error','intent-conflict'); end if;
  return jsonb_build_object('id',r.id,'state',r.state,'duplicate',true,'sendAuthorized',false);
 end if;
 insert into outbound_ledger(tenant_id,intent_key,destination,content_snapshot,fingerprint,created_by)
 values(t,p_key,p_destination,p_content,f,current_setting('app.user_id')) returning * into r;
 insert into outbound_ledger_events(tenant_id,outbound_id,to_state,actor) values(t,r.id,'prepared',current_setting('app.user_id'));
 return jsonb_build_object('id',r.id,'state',r.state,'duplicate',false,'sendAuthorized',false);
end $$;
revoke all on function prepare_outbound(text,text,jsonb) from public;
grant execute on function prepare_outbound(text,text,jsonb) to wakeel_app;

-- نفس التوسيع في تحقق الإيصالات (النواة + اليتيم): المستلم قد يكون psid:
create or replace function ingest_receipt_core(p_tenant text, p_boundary text, p_outbound_id bigint, p_provider_message_id text, p_recipient_e164 text, p_status text, p_receipt_at timestamptz, p_raw jsonb) returns jsonb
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

create or replace function ingest_receipt_orphan_channel(p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=current_setting('app.tenant_id',true); h text;
begin
 if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$|^psid:[0-9]{1,32}$'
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
