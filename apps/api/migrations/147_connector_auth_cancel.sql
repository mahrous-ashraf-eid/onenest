-- Local cancellation only, never a remote provider revoke.
alter table connector_auth_attempts drop constraint connector_auth_attempts_disposition_check;
alter table connector_auth_attempts add constraint connector_auth_attempts_disposition_check check(disposition in('denied','code-received','cancelled'));
create function cancel_connector_auth(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));
 perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;
 perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.status='claimed' and r.disposition='cancelled' then return jsonb_build_object('attemptId',r.id,'status','cancelled','connectionEstablished',false,'remoteRevoked',false);end if;
 if r.status<>'pending' or r.expires_at<=clock_timestamp() then return jsonb_build_object('error','auth-attempt-not-pending');end if;
 update connector_auth_attempts set status='claimed',claimed_at=clock_timestamp(),disposition='cancelled' where id=r.id;
 return jsonb_build_object('attemptId',r.id,'status','cancelled','connectionEstablished',false,'remoteRevoked',false);
end $$;
revoke all on function cancel_connector_auth(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function cancel_connector_auth(bigint,text,text) to wakeel_app;
create or replace function connector_callback_status(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if not found or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'status',case
 when r.disposition='cancelled' then 'cancelled'
 when r.disposition='denied' then 'denied'
 when r.disposition='code-received' then 'exchange-not-implemented'
 when r.status='claimed' then 'claimed-unresolved'
 when r.expires_at<=clock_timestamp() then 'expired' else 'pending' end,
 'connectionEstablished',false);
end $$;
