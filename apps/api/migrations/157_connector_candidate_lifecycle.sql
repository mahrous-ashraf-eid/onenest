-- Unverified duration metadata only. Never derive absolute expiry from receive time.
create function store_connector_account_candidate_v2(p_id bigint,p_flow text,p_binding text,p_receipt text,p_subject text,p_professional text,p_permissions jsonb,p_lifecycle jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;begin
 if p_lifecycle is not null and p_lifecycle<>'null'::jsonb then
  if jsonb_typeof(p_lifecycle)<>'object' or p_lifecycle->>'state' is distinct from 'unverified-expiry-metadata' or p_lifecycle->'providerVerified' is distinct from 'false'::jsonb or p_lifecycle->'refreshAuthorized' is distinct from 'false'::jsonb or p_lifecycle->'connectionEstablished' is distinct from 'false'::jsonb or (select count(*) from jsonb_object_keys(p_lifecycle))<>6 or jsonb_typeof(p_lifecycle->'receivedAt') is distinct from 'number' or jsonb_typeof(p_lifecycle->'expiresInSeconds') is distinct from 'number' then return jsonb_build_object('error','invalid-token-lifecycle');end if;
  if (p_lifecycle->>'receivedAt')::numeric<0 or (p_lifecycle->>'receivedAt')::numeric>8640000000000000 or trunc((p_lifecycle->>'receivedAt')::numeric)<>(p_lifecycle->>'receivedAt')::numeric or (p_lifecycle->>'expiresInSeconds')::numeric not between 1 and 5184000 or trunc((p_lifecycle->>'expiresInSeconds')::numeric)<>(p_lifecycle->>'expiresInSeconds')::numeric then return jsonb_build_object('error','invalid-token-lifecycle');end if;
 end if;
 result:=store_connector_account_candidate(p_id,p_flow,p_binding,p_receipt,p_subject,p_professional,p_permissions);
 if result->'candidateStored' is distinct from 'true'::jsonb then return result;end if;
 if p_lifecycle is not null and p_lifecycle<>'null'::jsonb then update connector_token_quarantine set account_candidate=account_candidate||jsonb_build_object('lifecycle',p_lifecycle) where attempt_id=p_id and receipt_id=p_receipt;end if;
 return result;
end $$;
revoke all on function store_connector_account_candidate_v2(bigint,text,text,text,text,text,jsonb,jsonb) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review,wakeel_custody;
grant execute on function store_connector_account_candidate_v2(bigint,text,text,text,text,text,jsonb,jsonb) to wakeel_app;
