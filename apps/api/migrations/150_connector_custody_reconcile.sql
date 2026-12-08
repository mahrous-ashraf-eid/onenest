-- Metadata-only recovery after storage/finish acknowledgement loss. Never retry exchange.
create function reconcile_connector_quarantine(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;receipt text;begin
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.status is distinct from 'claimed' or r.disposition is distinct from 'code-received' or r.exchange_phase is null or r.exchange_phase not in('exchanging','uncertain','quarantined') then return jsonb_build_object('error','exchange-not-reconcilable');end if;
 select receipt_id into receipt from connector_token_quarantine where attempt_id=r.id and tenant_id=t and flow=p_flow and binding_hash=p_binding;
 if receipt is null then return jsonb_build_object('attemptId',r.id,'status','custody-unresolved','connectionEstablished',false,'retrySafe',false);end if;
 if r.exchange_phase='quarantined' and r.quarantine_receipt is distinct from receipt then return jsonb_build_object('error','quarantine-receipt-conflict','connectionEstablished',false,'retrySafe',false);end if;
 update connector_auth_attempts set exchange_phase='quarantined',quarantine_receipt=receipt where id=r.id;
 return jsonb_build_object('attemptId',r.id,'status','quarantined','custodyReconciled',true,'connectionEstablished',false,'retrySafe',false);
end $$;
revoke all on function reconcile_connector_quarantine(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function reconcile_connector_quarantine(bigint,text,text) to wakeel_app;
