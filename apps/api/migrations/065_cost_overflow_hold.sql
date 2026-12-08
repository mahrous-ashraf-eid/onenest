-- Forward repair: overflow is a reservation-level reconciliation hold.
-- No release/clear function exists; explicit audited reconciliation is future work.
alter table local_cost_reservations add column reconciliation_required boolean not null default false;
alter table local_cost_reservations add column attempt_key text;
alter table local_cost_reservations add column attempt_actual bigint;
alter table local_cost_reservations add column attempt_kind text;
-- Preserve unresolved attempts already recorded by 064 in append-only events.
with latest as (
 select distinct on(reservation_id) reservation_id,detail from local_cost_events
 where event='overflow-held' order by reservation_id,id desc
)
update local_cost_reservations r set reconciliation_required=true,outcome_uncertain=true,
 attempt_actual=(latest.detail->>'actual')::bigint,attempt_kind='settled'
from latest where r.id=latest.reservation_id and r.state='held';
create or replace function settle_local_cost(p_reservation bigint,p_key text,p_kind text,p_actual bigint,p_currency text,p_scale integer) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();g local_cost_grants%rowtype;r local_cost_reservations%rowtype;stopit boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 select * into r from local_cost_reservations where id=p_reservation and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 select * into g from local_cost_grants where id=r.grant_id for update;perform outbound_owner_boundary();
 if p_kind is null or p_kind not in ('unknown','settled','no-charge') or p_currency is distinct from g.currency or p_scale is distinct from g.scale then return jsonb_build_object('error','invalid-settlement'); end if;
 if r.reconciliation_required then return jsonb_build_object('error','reconciliation-required','stopped',true,'duplicate',r.attempt_key is not null and r.attempt_key is not distinct from p_key and r.attempt_actual is not distinct from p_actual and r.attempt_kind is not distinct from p_kind); end if;
 if p_kind='unknown' then
  if r.state<>'held' then return jsonb_build_object('error','terminal'); end if;
  if p_actual is not null or p_key is not null then return jsonb_build_object('error','unknown-not-settlement'); end if;
  if not r.outcome_uncertain then
   update local_cost_reservations set outcome_uncertain=true where id=r.id;
   insert into local_cost_events(tenant_id,grant_id,reservation_id,event) values(t,g.id,r.id,'unknown-held');
  end if;
  return jsonb_build_object('state','held','sendAuthorized',false);
 end if;
 if p_key is null or length(p_key) not between 1 and 200 or p_actual is null or p_actual<0 or p_kind='no-charge' and p_actual<>0 then return jsonb_build_object('error','invalid-settlement'); end if;
 if r.state<>'held' then
  if r.settlement_key=p_key and r.actual=p_actual and r.settlement_kind=p_kind then return jsonb_build_object('state',r.state,'duplicate',true,'sendAuthorized',false); end if;
  return jsonb_build_object('error','settlement-conflict');
 end if;
 if r.outcome_uncertain and p_kind='no-charge' then return jsonb_build_object('error','reconciliation-required'); end if;
 if exists(select 1 from local_cost_reservations where tenant_id=t and (settlement_key=p_key or attempt_key=p_key)) then return jsonb_build_object('error','settlement-key-conflict'); end if;
 if g.spent::numeric+p_actual>9223372036854775807 then
  update local_cost_grants set stopped=true where id=g.id;
  update local_cost_reservations set outcome_uncertain=true,reconciliation_required=true,attempt_key=p_key,attempt_actual=p_actual,attempt_kind=p_kind where id=r.id;
  insert into local_cost_events(tenant_id,grant_id,reservation_id,event,detail) values(t,g.id,r.id,'overflow-held',jsonb_build_object('actual',p_actual));
  return jsonb_build_object('error','overflow','stopped',true);
 end if;
 stopit:=p_actual>r.maximum or g.spent::numeric+p_actual+g.reserved-r.maximum>g.cap;
 update local_cost_grants set spent=spent+p_actual,reserved=reserved-r.maximum,stopped=stopped or stopit where id=g.id;
 update local_cost_reservations set state=case when p_kind='no-charge' then 'released' else 'settled' end,settlement_key=p_key,actual=p_actual,settlement_kind=p_kind where id=r.id;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event,detail) values(t,g.id,r.id,'local-settlement',jsonb_build_object('actual',p_actual,'stop',stopit));
 return jsonb_build_object('state',case when p_kind='no-charge' then 'released' else 'settled' end,'stopped',g.stopped or stopit,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function settle_local_cost(bigint,text,text,bigint,text,integer) from public;
grant execute on function settle_local_cost(bigint,text,text,bigint,text,integer) to wakeel_app;

