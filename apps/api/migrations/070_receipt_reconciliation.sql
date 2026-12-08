-- Fixture receipt ingestion + reconciliation for the outbound preparation ledger.
-- Mirrors providers/whatsapp-wire.mjs reduceReceipt semantics durably. Every row is
-- local_fixture evidence: an applied state here is a rehearsal result, never proof of
-- real provider delivery. No worker, route, network client or budget mutation.
-- Unknown outcomes keep their cost reservations; a failed delivery receipt is NOT
-- trustworthy evidence that no charge occurred, so this migration never releases holds.

alter table outbound_ledger drop constraint outbound_ledger_state_check;
alter table outbound_ledger add constraint outbound_ledger_state_check
 check(state in ('prepared','leased','unknown','accepted','sent','rejected','failed','delivered','read','cancelled'));
alter table outbound_ledger add column hold_reason text;

create table outbound_receipt_evidence (
 id bigserial primary key, tenant_id text not null,
 outbound_id bigint references outbound_ledger(id),
 provider_message_id text, recipient_e164 text,
 status text not null check(status in ('sent','delivered','read','failed')),
 receipt_at timestamptz not null, raw_hash text not null,
 verdict text not null check(verdict in ('applied','duplicate','held','conflict')),
 note text, created_at timestamptz not null default now()
);
revoke all on outbound_receipt_evidence from public,wakeel_app;

-- One evidence row per exact fixture payload per tenant (idempotent duplicates).
create unique index receipt_evidence_exact_once on outbound_receipt_evidence(tenant_id,raw_hash);

create function ingest_receipt_local(p_outbound_id bigint,p_provider_message_id text,p_recipient_e164 text,p_status text,p_receipt_at timestamptz,p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; h text; cur_rank int; new_rank int;
begin
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$'
 or p_receipt_at is null or p_raw is null or jsonb_typeof(p_raw)<>'object' then
  return jsonb_build_object('error','invalid-receipt');
 end if;
 h:=encode(digest(convert_to(p_raw::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_outbound_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 -- Exact same fixture payload replayed: idempotent duplicate, no new evidence row.
 if exists(select 1 from outbound_receipt_evidence where tenant_id=t and raw_hash=h) then
  return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
 end if;
 -- Unmatched or premature receipts are quarantined without touching the operation.
 if r.provider_message_id is null then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','no-acceptance-recorded');
  return jsonb_build_object('state',r.state,'verdict','held','reason','no-acceptance-recorded','sendAuthorized',false,'localFixture',true);
 end if;
 if r.provider_message_id<>p_provider_message_id or r.destination<>p_recipient_e164 then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','unmatched-message-or-recipient');
  return jsonb_build_object('state',r.state,'verdict','held','reason','unmatched-message-or-recipient','sendAuthorized',false,'localFixture',true);
 end if;
 cur_rank:=case r.state when 'accepted' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else null end;
 -- Receipts against non-dispatch states are held and flag the operation for review.
 if cur_rank is null and r.state<>'failed' then
  update outbound_ledger set hold_reason=coalesce(hold_reason,'receipt-on-'||r.state),updated_at=now() where id=r.id;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','invalid-current-state');
  return jsonb_build_object('state',r.state,'verdict','held','reason','invalid-current-state','sendAuthorized',false,'localFixture',true);
 end if;
 if p_status='failed' then
  if r.state='failed' then
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate',null);
   return jsonb_build_object('state','failed','verdict','duplicate','sendAuthorized',false,'localFixture',true);
  end if;
  if cur_rank>=2 then
   update outbound_ledger set hold_reason=coalesce(hold_reason,'conflicting-receipts'),updated_at=now() where id=r.id;
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','failure-after-delivery-evidence');
   return jsonb_build_object('state',r.state,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  update outbound_ledger set state='failed',updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,'failed',current_setting('app.user_id'));
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null);
  return jsonb_build_object('state','failed','verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 new_rank:=case p_status when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 end;
 if r.state='failed' then
  -- Delivery evidence can supersede a failure callback; the conflict stays recorded.
  if new_rank>=2 then
   update outbound_ledger set state=p_status,hold_reason=coalesce(hold_reason,'failure-superseded-by-delivery-evidence'),updated_at=now() where id=r.id;
   insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'failed',p_status,current_setting('app.user_id'));
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','delivery-supersedes-failure');
   return jsonb_build_object('state',p_status,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate','kept-failed-state');
  return jsonb_build_object('state','failed','verdict','duplicate','conflict',true,'sendAuthorized',false,'localFixture',true);
 end if;
 if new_rank>cur_rank then
  update outbound_ledger set state=p_status,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,p_status,current_setting('app.user_id'));
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null);
  return jsonb_build_object('state',p_status,'verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note)
  values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate','no-downgrade');
 return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function ingest_receipt_local(bigint,text,text,text,timestamptz,jsonb) from public;
grant execute on function ingest_receipt_local(bigint,text,text,text,timestamptz,jsonb) to wakeel_app;
