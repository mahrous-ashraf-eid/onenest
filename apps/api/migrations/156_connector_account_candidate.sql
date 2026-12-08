-- Correlated metadata candidate only. Never a verified or activated connection.
alter table connector_token_quarantine add column account_candidate jsonb;
create function store_connector_account_candidate(p_id bigint,p_flow text,p_binding text,p_receipt text,p_subject text,p_professional text,p_permissions jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 if p_flow is distinct from 'instagram-login' or p_subject is null or p_subject !~ '^[0-9]{1,32}$' or p_professional is null or p_professional !~ '^[0-9]{1,32}$' or p_permissions is null or jsonb_typeof(p_permissions)<>'array' then return jsonb_build_object('error','invalid-account-candidate');end if;
 if jsonb_array_length(p_permissions) not between 1 and 4 or not p_permissions ? 'instagram_business_basic' or exists(select 1 from jsonb_array_elements_text(p_permissions)x where x not in('instagram_business_basic','instagram_business_manage_comments','instagram_business_manage_messages','instagram_business_content_publish')) or (select count(distinct x) from jsonb_array_elements_text(p_permissions)x)<>jsonb_array_length(p_permissions) then return jsonb_build_object('error','invalid-account-candidate');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.exchange_phase is distinct from 'exchanging' then return jsonb_build_object('error','exchange-not-in-flight');end if;
 update connector_token_quarantine set account_candidate=jsonb_build_object('state','correlated-candidate','appScopedSubject',p_subject,'professionalAccountId',p_professional,'grantedPermissions',p_permissions,'providerVerified',false,'connectionEstablished',false,'sendAuthorized',false) where attempt_id=r.id and tenant_id=t and flow=p_flow and binding_hash=p_binding and receipt_id=p_receipt and account_candidate is null;
 if not found then return jsonb_build_object('error','candidate-custody-unavailable');end if;
 return jsonb_build_object('candidateStored',true,'connectionEstablished',false);
end $$;
create function connector_account_candidate(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;candidate jsonb;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.exchange_phase is distinct from 'quarantined' then return jsonb_build_object('error','candidate-not-quarantined');end if;
 select account_candidate into candidate from connector_token_quarantine where attempt_id=r.id and tenant_id=t and flow=p_flow and binding_hash=p_binding and receipt_id=r.quarantine_receipt;
 if candidate is null then return jsonb_build_object('error','candidate-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'candidate',candidate,'connectionEstablished',false);
end $$;
revoke all on function store_connector_account_candidate(bigint,text,text,text,text,text,jsonb),connector_account_candidate(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review,wakeel_custody;
grant execute on function store_connector_account_candidate(bigint,text,text,text,text,text,jsonb),connector_account_candidate(bigint,text,text) to wakeel_app;
