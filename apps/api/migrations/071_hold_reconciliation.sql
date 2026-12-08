-- Audited operator reconciliation for held outbound operations.
-- A human decision can clear a hold or mark an operation failed; it can NEVER
-- create delivery evidence (no upgrading to sent/delivered/read) and never
-- releases cost reservations. Every decision is append-only audited with actor,
-- rationale and the conflicting-evidence count at decision time. Fixture scope.

create table outbound_reconciliation_decisions (
 id bigserial primary key, tenant_id text not null, outbound_id bigint not null references outbound_ledger(id),
 decision text not null check(decision in ('release','fail')),
 note text not null, evidence_count integer not null, actor text not null,
 created_at timestamptz not null default now()
);
revoke all on outbound_reconciliation_decisions from public,wakeel_app;

create function reconcile_hold_local(p_outbound_id bigint,p_decision text,p_note text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; evc int;
begin
 if p_decision is null or p_decision not in ('release','fail')
 or p_note is null or length(btrim(p_note))<3 or length(p_note)>500 then
  return jsonb_build_object('error','invalid-decision');
 end if;
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_outbound_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 if r.hold_reason is null then return jsonb_build_object('error','no-hold'); end if;
 if r.state='cancelled' then return jsonb_build_object('error','invalid-state'); end if;
 select count(*) into evc from outbound_receipt_evidence where tenant_id=t and outbound_id=r.id and verdict='conflict';
 insert into outbound_reconciliation_decisions(tenant_id,outbound_id,decision,note,evidence_count,actor)
  values(t,r.id,p_decision,btrim(p_note),evc,current_setting('app.user_id'));
 if p_decision='fail' and r.state not in ('failed','rejected') then
  update outbound_ledger set state='failed',hold_reason=null,generation=generation+1,lease_token=null,lease_until=null,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,'failed',current_setting('app.user_id'));
  return jsonb_build_object('state','failed','decision','fail','conflictingEvidence',evc,'budgetReleased',false,'sendAuthorized',false,'localFixture',true);
 end if;
 update outbound_ledger set hold_reason=null,updated_at=now() where id=r.id;
 return jsonb_build_object('state',(select state from outbound_ledger where id=r.id),'decision',p_decision,'conflictingEvidence',evc,'budgetReleased',false,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function reconcile_hold_local(bigint,text,text) from public;
grant execute on function reconcile_hold_local(bigint,text,text) to wakeel_app;
