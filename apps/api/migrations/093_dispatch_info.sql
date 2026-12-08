-- 093: قراءة سياق الإرسال لعامل التمرين المحلي (P3). الجداول function-only،
-- والعامل يحتاج معرّفات العملية + الوجهة + أساس التكلفة بلا منح قراءة للجداول.
-- صاحب-جلسة فحسب؛ العامل الحقيقي المستقبلي يحتاج هوية خدمة ضيقة (dispatch-readiness).
create or replace function dispatch_info_local(p_operation_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); op local_sales_operations%rowtype; o outbound_ledger%rowtype; g local_cost_grants%rowtype;
begin
 perform outbound_owner_boundary();
 select * into op from local_sales_operations where id=p_operation_id and tenant_id=t;
 if not found then return jsonb_build_object('error','not-found'); end if;
 select * into o from outbound_ledger where id=op.outbound_id and tenant_id=t;
 select * into g from local_cost_grants where id=op.grant_id and tenant_id=t;
 return jsonb_build_object(
  'operationId',op.id,'outboundId',op.outbound_id,'reservationId',op.reservation_id,
  'operationKey','sales:'||op.message_id,'destination',o.destination,
  'text',o.content_snapshot->>'text','currency',g.currency,'scale',g.scale,
  'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function dispatch_info_local(bigint) from public;
grant execute on function dispatch_info_local(bigint) to wakeel_app;

-- إعادة البوابة بعد الاستئجار: العملية المستأجرة من قِبلنا مقبولة بشرط إثبات حيازة
-- الاستئجار (الرمز نفسه). التوقيع القديم الأحادي يُسقط حتى لا يبقى تحميل زائد.
drop function if exists dispatch_gate_local(bigint);
create function dispatch_gate_local(p_operation_id bigint, p_lease_token text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); op local_sales_operations%rowtype; g local_cost_grants%rowtype;
 rs local_cost_reservations%rowtype; o outbound_ledger%rowtype; reasons text[]:='{}';
begin
 -- Fixed global ordering shared with the coordinator: cost ledger before outbound.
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
  -- prepared مؤهلة؛ leased مقبولة فقط لحامل رمز الاستئجار نفسه (إعادة البوابة بعد
  -- الاستئجار). رمز غير مطابق أو غائب مع leased = ليست مؤهلة لعامل آخر.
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
