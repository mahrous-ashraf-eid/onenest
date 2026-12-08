-- Read back exact opaque receipt after atomic service custody commit. No token read.
create or replace function connector_exchange_status(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'phase',coalesce(r.exchange_phase,'not-started'),'retrySafe',false,'connectionEstablished',false,'quarantineReceipt',r.quarantine_receipt);
end $$;
revoke all on function connector_exchange_status(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function connector_exchange_status(bigint,text,text) to wakeel_app;
