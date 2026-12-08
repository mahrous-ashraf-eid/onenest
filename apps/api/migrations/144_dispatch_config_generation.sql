-- No backfill: old configured origin cannot claim a captured generation.
alter table outbound_ledger add column if not exists origin_config_revision uuid;
drop function if exists bind_outbound_channel(bigint,text);
create function bind_outbound_channel(p_id bigint, p_channel text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; pid text;rev uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 if p_channel is null or p_channel !~ '^[a-z0-9_]{1,40}$'
 or not exists(select 1 from tenant_channels where id=p_channel and tenant_id=t) then
  return jsonb_build_object('error','invalid-channel');
 end if;
 select mc.phone_number_id,mc.revision into pid,rev from channel_meta_config mc where mc.channel_id=p_channel;
 if r.channel_origin is not null then
  if r.channel_origin<>p_channel or r.origin_phone_id is distinct from pid or r.origin_config_revision is distinct from rev then return jsonb_build_object('error','origin-immutable'); end if;
  return jsonb_build_object('id',r.id,'channelOrigin',r.channel_origin,'originPhoneId',r.origin_phone_id,'duplicate',true,'sendAuthorized',false);
 end if;
 update outbound_ledger set channel_origin=p_channel,origin_phone_id=pid,origin_config_revision=rev,updated_at=now() where id=r.id;
 insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor)
  values(t,r.id,r.state,r.state,'bind-channel:'||current_setting('app.user_id'));
 return jsonb_build_object('id',r.id,'channelOrigin',p_channel,'originPhoneId',pid,'duplicate',false,'sendAuthorized',false);
end $$;
revoke all on function bind_outbound_channel(bigint,text) from public;
grant execute on function bind_outbound_channel(bigint,text) to wakeel_app;


-- Pre-call local dispatch gate rejects revoked channels and changed captured provider identity.
create or replace function dispatch_gate_local(p_operation_id bigint, p_lease_token text default null) returns jsonb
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
  if o.channel_origin is not null then
   if not exists(select 1 from tenant_channels where id=o.channel_origin and tenant_id=t and status='active') then
    reasons:=array_append(reasons,'channel-inactive');
   end if;
   if o.origin_config_revision is distinct from (select revision from channel_meta_config where channel_id=o.channel_origin) then
    reasons:=array_append(reasons,'origin-config-changed');
   end if;
   if o.origin_phone_id is distinct from (select phone_number_id from channel_meta_config where channel_id=o.channel_origin) then
    reasons:=array_append(reasons,'origin-account-changed');
   end if;
  end if;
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

