-- Encrypted material only, for explicit server-side authentication. No plaintext SQL.
create function connector_quarantine_envelope(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;q connector_token_quarantine%rowtype;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.exchange_phase is distinct from 'quarantined' then return jsonb_build_object('error','custody-not-quarantined');end if;
 select * into q from connector_token_quarantine where attempt_id=r.id and tenant_id=t and flow=p_flow and binding_hash=p_binding and receipt_id=r.quarantine_receipt;
 if q.attempt_id is null then return jsonb_build_object('error','custody-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'tenantId',t,'flow',p_flow,'binding',p_binding,'receiptId',q.receipt_id,'keyVersion',q.key_version,'envelope',q.envelope);
end $$;
revoke all on function connector_quarantine_envelope(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function connector_quarantine_envelope(bigint,text,text) to wakeel_app;
