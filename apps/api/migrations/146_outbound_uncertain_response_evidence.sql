alter table outbound_ledger add column if not exists observed_response_id text;
create or replace function record_outbound_local(p_id bigint,p_token text,p_generation integer,p_outcome text,p_message text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 if r.state<>'leased' or p_token is null or p_generation is null or r.lease_token is distinct from p_token or r.generation<>p_generation
 then return jsonb_build_object('error','stale-fence'); end if;
 -- Preserve syntactically valid accepted response evidence separately, never as acceptance authority.
 if r.lease_until<=clock_timestamp() then
  if p_outcome='accepted' and p_message is not null and length(p_message) between 1 and 200 and p_message !~ '[[:space:][:cntrl:]]' then
   update outbound_ledger set observed_response_id=p_message where id=r.id;
  end if;
  p_outcome:='unknown';p_message:=null;
 end if;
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


create function outbound_recovery_local(p_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r outbound_ledger%rowtype;begin
 select * into r from outbound_ledger where id=p_id and tenant_id=t;
 perform outbound_owner_boundary();
 if r.id is null then return jsonb_build_object('error','not-found');end if;
 return jsonb_build_object('state',r.state,'observedResponseId',r.observed_response_id,'acceptedMessageId',r.provider_message_id,'evidenceOnly',true,'retrySafe',false,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function outbound_recovery_local(bigint) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function outbound_recovery_local(bigint) to wakeel_app;
