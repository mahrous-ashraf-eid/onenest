-- Preparation ledger only. No API route, provider client or delivery worker.
-- Rows record exact envelopes, never confer authority to send them.
create table outbound_ledger (
 id bigserial primary key, tenant_id text not null references tenants(id), intent_key text not null,
 evidence_mode text not null default 'local_fixture' check(evidence_mode='local_fixture'),
 destination text not null, content_snapshot jsonb not null, fingerprint text not null,
 state text not null default 'prepared' check(state in ('prepared','leased','unknown','accepted','rejected','delivered','read','cancelled')),
 generation integer not null default 1, lease_token text, lease_until timestamptz,
 provider_message_id text, created_by text not null, created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(), unique(tenant_id,intent_key)
);
create unique index outbound_provider_message_once on outbound_ledger(tenant_id,provider_message_id) where provider_message_id is not null;
create table outbound_ledger_events (
 id bigserial primary key, tenant_id text not null, outbound_id bigint not null references outbound_ledger(id),
 from_state text, to_state text not null, actor text not null, created_at timestamptz not null default now()
);
revoke all on outbound_ledger,outbound_ledger_events from public,wakeel_app;

create function prepare_outbound(p_key text,p_destination text,p_content jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; f text;
begin
 if p_key is null or length(p_key) not between 1 and 120 or p_destination is null
 or p_destination !~ '^\+[1-9][0-9]{6,14}$' or p_content is null or jsonb_typeof(p_content)<>'object'
 or (select count(*) from jsonb_object_keys(case when jsonb_typeof(p_content)='object' then p_content else '{}'::jsonb end))<>1 or jsonb_typeof(p_content->'text') is distinct from 'string'
 or length(p_content->>'text') not between 1 and 4096 or btrim(p_content->>'text')='' then
  return jsonb_build_object('error','invalid-envelope');
 end if;
 f:=encode(digest(convert_to(jsonb_build_array(p_destination,p_content)::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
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

-- Local claim/fencing rehearsal. Return no destination/content/token credentials.
-- Stale leases become UNKNOWN, never automatically prepared for another send.
create function claim_outbound_local(p_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 if r.state='leased' and r.lease_until<=now() then
  update outbound_ledger set state='unknown',lease_token=null,lease_until=null,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'leased','unknown',current_setting('app.user_id'));
  return jsonb_build_object('state','unknown','retrySafe',false,'sendAuthorized',false);
 end if;
 if r.state<>'prepared' then return jsonb_build_object('state',r.state,'claimed',false,'sendAuthorized',false); end if;
 update outbound_ledger set state='leased',lease_token=encode(gen_random_bytes(24),'hex'),lease_until=now()+interval '60 seconds',updated_at=now() where id=r.id returning * into r;
 insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'prepared','leased',current_setting('app.user_id'));
 return jsonb_build_object('id',r.id,'state','leased','leaseToken',r.lease_token,'generation',r.generation,'claimed',true,'sendAuthorized',false);
end $$;
revoke all on function claim_outbound_local(bigint) from public;
grant execute on function claim_outbound_local(bigint) to wakeel_app;

-- Fixture outcome recording only. No caller can mark delivered/read here.
create function record_outbound_local(p_id bigint,p_token text,p_generation integer,p_outcome text,p_message text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 if r.state<>'leased' or p_token is null or p_generation is null or r.lease_token is distinct from p_token or r.generation<>p_generation
 then return jsonb_build_object('error','stale-fence'); end if;
 if r.lease_until<=now() then p_outcome:='unknown'; p_message:=null; end if;
 if p_outcome is null or p_outcome not in ('accepted','rejected','unknown') then return jsonb_build_object('error','invalid-outcome'); end if;
 if p_outcome='accepted' and (p_message is null or length(p_message) not between 1 and 200 or p_message ~ '[[:space:]]') then return jsonb_build_object('error','message-id-required'); end if;
 if p_outcome<>'accepted' and p_message is not null then return jsonb_build_object('error','unexpected-message-id'); end if;
 if p_outcome='accepted' and exists(select 1 from outbound_ledger where tenant_id=t and provider_message_id=p_message and id<>r.id) then return jsonb_build_object('error','message-id-conflict'); end if;
 update outbound_ledger set state=p_outcome,provider_message_id=p_message,lease_token=null,lease_until=null,updated_at=now() where id=r.id;
 insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'leased',p_outcome,current_setting('app.user_id'));
 return jsonb_build_object('state',p_outcome,'retrySafe',false,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function record_outbound_local(bigint,text,integer,text,text) from public;
grant execute on function record_outbound_local(bigint,text,integer,text,text) to wakeel_app;

create function cancel_outbound(p_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype; nextstate text;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 -- Revocation can stop preparation, not unsend a possibly in-flight request.
 nextstate:=case when r.state='prepared' then 'cancelled' when r.state='leased' then 'unknown' else r.state end;
 if nextstate<>r.state then
  update outbound_ledger set state=nextstate,generation=generation+1,lease_token=null,lease_until=null,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,nextstate,current_setting('app.user_id'));
 end if;
 return jsonb_build_object('state',nextstate,'sendAuthorized',false,'retrySafe',false);
end $$;
revoke all on function cancel_outbound(bigint) from public;
grant execute on function cancel_outbound(bigint) to wakeel_app;
