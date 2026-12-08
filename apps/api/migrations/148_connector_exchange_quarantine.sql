-- Inactive durable exchange boundary. No token/code/custody key in this ledger.
alter table connector_auth_attempts add column if not exists exchange_phase text check(exchange_phase in('exchanging','quarantined','uncertain'));
alter table connector_auth_attempts add column if not exists quarantine_receipt text;
create function start_connector_exchange(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.expires_at<=clock_timestamp() or r.status<>'claimed' or r.disposition is distinct from 'code-received' or r.exchange_phase is not null then return jsonb_build_object('error','exchange-not-startable');end if;
 update connector_auth_attempts set exchange_phase='exchanging' where id=r.id;
 return jsonb_build_object('attemptId',r.id,'started',true,'connectionEstablished',false);
end $$;
create function finish_connector_exchange(p_id bigint,p_flow text,p_binding text,p_phase text,p_receipt text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 if p_phase is null or p_phase not in('quarantined','uncertain') or (p_phase='quarantined' and (p_receipt is null or p_receipt !~ '^[A-Za-z0-9_-]{1,120}$')) or (p_phase='uncertain' and p_receipt is not null) then return jsonb_build_object('error','invalid-exchange-outcome');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.exchange_phase is distinct from 'exchanging' then return jsonb_build_object('error','exchange-not-in-flight');end if;
 update connector_auth_attempts set exchange_phase=p_phase,quarantine_receipt=p_receipt where id=r.id;
 return jsonb_build_object('attemptId',r.id,'phase',p_phase,'connectionEstablished',false);
end $$;
create function connector_exchange_status(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'phase',coalesce(r.exchange_phase,'not-started'),'retrySafe',false,'connectionEstablished',false);
end $$;
revoke all on function start_connector_exchange(bigint,text,text),finish_connector_exchange(bigint,text,text,text,text),connector_exchange_status(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function start_connector_exchange(bigint,text,text),finish_connector_exchange(bigint,text,text,text,text),connector_exchange_status(bigint,text,text) to wakeel_app;
