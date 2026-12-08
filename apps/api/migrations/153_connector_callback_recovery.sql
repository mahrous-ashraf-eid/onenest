-- Hash-only bound metadata recovery. Never consumes state or returns code/token.
create function recover_connector_callback(p_hash text,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;begin
 if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error','invalid-recovery-hash');end if;
 select * into r from connector_auth_attempts where tenant_id=t and state_hash=p_hash;
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'status',case when r.exchange_phase is not null then r.exchange_phase when r.disposition in('denied','cancelled') then r.disposition when r.status='claimed' then 'exchange-unresolved' when r.expires_at<=clock_timestamp() then 'expired' else 'pending' end,'connectionEstablished',false,'providerVerified',false,'retrySafe',false);
end $$;
revoke all on function recover_connector_callback(text,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function recover_connector_callback(text,text,text) to wakeel_app;
