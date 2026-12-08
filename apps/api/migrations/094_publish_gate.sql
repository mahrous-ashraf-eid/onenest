-- 094: بوابة إرسال النشر المحلي (P4). مثل 074 لكن لعمليات النشر: لا سجل صادر
-- رسائلي هنا (النشر ليس رسالة)، والفحص على المنحة والحجز فقط عند حدّ الإرسال.
-- اجتياز = أهلية تحت دليل تمرين، وليس تفويض نشر إطلاقًا.
create or replace function publish_gate_local(p_grant bigint, p_revision integer, p_reservation bigint) returns jsonb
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
 end if;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event,detail)
  values(t,g.id,rs.id,case when array_length(reasons,1) is null then 'publish-gate-passed' else 'publish-gate-failed' end,
         jsonb_build_object('reasons',reasons));
 return jsonb_build_object('eligible',array_length(reasons,1) is null,'reasons',reasons,'currency',g.currency,'scale',g.scale,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function publish_gate_local(bigint,integer,bigint) from public;
grant execute on function publish_gate_local(bigint,integer,bigint) to wakeel_app;
