-- Disconnected fixture authority + cash-reservation rehearsal. Not real authority,
-- billing or permission to spend. No relationship to credits or shopper payments.
create table local_cost_grants (
 id bigserial primary key,tenant_id text not null references tenants(id),revision integer not null default 1,
 provider_account text not null,action_class text not null,recipient_scope text not null,
 currency text not null check(currency ~ '^[A-Z]{3}$'),scale integer not null check(scale between 0 and 9),
 cap bigint not null check(cap>=0),spent bigint not null default 0 check(spent>=0),reserved bigint not null default 0 check(reserved>=0),
 starts_at timestamptz not null,ends_at timestamptz not null,revoked boolean not null default false,stopped boolean not null default false,
 evidence_mode text not null default 'local_fixture' check(evidence_mode='local_fixture'),
 check(ends_at>starts_at),unique(tenant_id,id)
);
create table local_cost_reservations (
 id bigserial primary key,tenant_id text not null,grant_id bigint not null,grant_revision integer not null,
 operation_key text not null,envelope_hash text not null,maximum bigint not null check(maximum>=0),
 rate_evidence text not null,rate_valid_until timestamptz not null,
 state text not null default 'held' check(state in ('held','settled','released')),
 outcome_uncertain boolean not null default false,settlement_key text,actual bigint,settlement_kind text,
 foreign key(tenant_id,grant_id) references local_cost_grants(tenant_id,id),
 unique(tenant_id,operation_key),unique(tenant_id,settlement_key)
);
create table local_cost_events (
 id bigserial primary key,tenant_id text not null,grant_id bigint not null,reservation_id bigint,event text not null,
 detail jsonb not null default '{}',created_at timestamptz not null default clock_timestamp()
);
revoke all on local_cost_grants,local_cost_reservations,local_cost_events from public,wakeel_app;

create function create_local_cost_grant(p_account text,p_action text,p_scope text,p_currency text,p_scale integer,p_cap bigint,p_start timestamptz,p_end timestamptz) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); g local_cost_grants%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));perform outbound_owner_boundary();
 if p_account is null or length(p_account) not between 1 and 120 or p_action is null or p_action not in ('sales-reply','content-publish','order-write')
 or p_scope is null or length(p_scope) not between 1 and 200 or p_currency is null or p_currency !~ '^[A-Z]{3}$'
 or p_scale is null or p_scale not between 0 and 9 or p_cap is null or p_cap<0 or p_start is null or p_end is null
 or p_end<=p_start or p_end<=clock_timestamp() or p_end>p_start+interval '31 days' then return jsonb_build_object('error','invalid-local-grant'); end if;
 insert into local_cost_grants(tenant_id,provider_account,action_class,recipient_scope,currency,scale,cap,starts_at,ends_at)
 values(t,p_account,p_action,p_scope,p_currency,p_scale,p_cap,p_start,p_end) returning * into g;
 insert into local_cost_events(tenant_id,grant_id,event) values(t,g.id,'local-grant-created');
 return jsonb_build_object('id',g.id,'revision',g.revision,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function create_local_cost_grant(text,text,text,text,integer,bigint,timestamptz,timestamptz) from public;
grant execute on function create_local_cost_grant(text,text,text,text,integer,bigint,timestamptz,timestamptz) to wakeel_app;

create function reserve_local_cost(p_grant bigint,p_revision integer,p_operation text,p_hash text,p_currency text,p_scale integer,p_max bigint,p_evidence text,p_valid timestamptz) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();g local_cost_grants%rowtype;r local_cost_reservations%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 select * into g from local_cost_grants where id=p_grant and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;perform outbound_owner_boundary();
 if p_operation is null or length(p_operation) not between 1 and 120 or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
 or p_max is null or p_max<0 or p_evidence is null or length(p_evidence) not between 1 and 200 then return jsonb_build_object('error','invalid-reservation'); end if;
 select * into r from local_cost_reservations where tenant_id=t and operation_key=p_operation;
 if found then
  if r.grant_id<>g.id or r.grant_revision is distinct from p_revision or r.envelope_hash<>p_hash or r.maximum<>p_max
  or g.currency is distinct from p_currency or g.scale is distinct from p_scale or r.rate_evidence<>p_evidence or r.rate_valid_until is distinct from p_valid then return jsonb_build_object('error','operation-conflict'); end if;
  return jsonb_build_object('id',r.id,'state',r.state,'duplicate',true,'sendAuthorized',false);
 end if;
 if g.revoked or g.stopped or p_revision is distinct from g.revision or clock_timestamp()<g.starts_at or clock_timestamp()>=g.ends_at
 or p_valid is null or p_valid<=clock_timestamp() then return jsonb_build_object('error','inactive-or-stale'); end if;
 if g.currency is distinct from p_currency or g.scale is distinct from p_scale then return jsonb_build_object('error','cost-basis-mismatch'); end if;
 if g.spent::numeric+g.reserved+p_max>g.cap then return jsonb_build_object('error','cap'); end if;
 insert into local_cost_reservations(tenant_id,grant_id,grant_revision,operation_key,envelope_hash,maximum,rate_evidence,rate_valid_until)
 values(t,g.id,g.revision,p_operation,p_hash,p_max,p_evidence,p_valid) returning * into r;
 update local_cost_grants set reserved=reserved+p_max where id=g.id;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event) values(t,g.id,r.id,'reserved');
 return jsonb_build_object('id',r.id,'state',r.state,'duplicate',false,'sendAuthorized',false);
end $$;
revoke all on function reserve_local_cost(bigint,integer,text,text,text,integer,bigint,text,timestamptz) from public;
grant execute on function reserve_local_cost(bigint,integer,text,text,text,integer,bigint,text,timestamptz) to wakeel_app;

-- Outcome evidence is fixture input only, not proof of provider billing.
-- Unknown holds cannot be released by a later no-charge assertion.
create function settle_local_cost(p_reservation bigint,p_key text,p_kind text,p_actual bigint,p_currency text,p_scale integer) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();g local_cost_grants%rowtype;r local_cost_reservations%rowtype;stopit boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 select * into r from local_cost_reservations where id=p_reservation and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 select * into g from local_cost_grants where id=r.grant_id for update;perform outbound_owner_boundary();
 if p_kind is null or p_kind not in ('unknown','settled','no-charge') or p_currency is distinct from g.currency or p_scale is distinct from g.scale then return jsonb_build_object('error','invalid-settlement'); end if;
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
 if exists(select 1 from local_cost_reservations where tenant_id=t and settlement_key=p_key) then return jsonb_build_object('error','settlement-key-conflict'); end if;
 if g.spent::numeric+p_actual>9223372036854775807 then
  update local_cost_grants set stopped=true where id=g.id;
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

create function revoke_local_cost_grant(p_grant bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();g local_cost_grants%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 select * into g from local_cost_grants where id=p_grant and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;perform outbound_owner_boundary();
 if not g.revoked then
  update local_cost_grants set revoked=true,revision=revision+1 where id=g.id;
  insert into local_cost_events(tenant_id,grant_id,event) values(t,g.id,'revoked-holds-retained');
 end if;
 return jsonb_build_object('revoked',true,'sendAuthorized',false);
end $$;
revoke all on function revoke_local_cost_grant(bigint) from public;
grant execute on function revoke_local_cost_grant(bigint) to wakeel_app;
