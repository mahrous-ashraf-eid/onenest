-- Bounds/status/quota only. Legacy key and ciphertext deliberately unchanged.
alter table connector_credentials add column revoked_at timestamptz, add column superseded_at timestamptz;
create or replace function store_connector_credential(p_platform text,p_store_ref text,p_secret text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); k text; nid bigint;
begin
 if p_platform is null or p_platform !~ '^[a-z0-9-]{2,30}$' then return jsonb_build_object('error','invalid-platform');end if;
 if p_store_ref is null or length(p_store_ref) not between 1 and 200 or p_store_ref ~ '[[:space:][:cntrl:]]' then return jsonb_build_object('error','invalid-store');end if;
 if p_secret is null or length(p_secret) not between 8 and 500 or octet_length(p_secret)>2048 or p_secret ~ '[[:cntrl:]]' then return jsonb_build_object('error','invalid-secret');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector:'||t,0));
 perform outbound_owner_boundary();
 if (select count(*) from connector_credentials where tenant_id=t)>=500 or (select count(*) from connector_credentials where tenant_id=t and platform=p_platform and store_ref=p_store_ref)>=50 then return jsonb_build_object('error','credential-quota');end if;
 select value into k from db_secrets where key='connector_cred';
 if k is null then return jsonb_build_object('error','credential-key-unavailable');end if;
 update connector_credentials set status='revoked',rotated_at=clock_timestamp(),superseded_at=clock_timestamp() where tenant_id=t and platform=p_platform and store_ref=p_store_ref and status='active';
 insert into connector_credentials(tenant_id,platform,store_ref,credential_enc) values(t,p_platform,p_store_ref,pgp_sym_encrypt(p_secret,k)) returning id into nid;
 return jsonb_build_object('id',nid,'platform',p_platform,'storeRef',p_store_ref,'status','active','sendAuthorized',false);
end $$;
create or replace function revoke_connector_credential(p_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();begin
 if p_id is null or p_id<1 then return jsonb_build_object('error','invalid-id');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector:'||t,0));perform outbound_owner_boundary();
 update connector_credentials set status='revoked',rotated_at=clock_timestamp(),revoked_at=clock_timestamp() where id=p_id and tenant_id=t and status='active';
 if not found then return jsonb_build_object('error','not-found');end if;
 return jsonb_build_object('id',p_id,'status','revoked','sendAuthorized',false);
end $$;
create or replace function connector_credential_status(p_platform text,p_store_ref text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_credentials%rowtype;begin
 if p_platform is null or p_platform !~ '^[a-z0-9-]{2,30}$' then return jsonb_build_object('error','invalid-platform');end if;
 if p_store_ref is null or length(p_store_ref) not between 1 and 200 or p_store_ref ~ '[[:space:][:cntrl:]]' then return jsonb_build_object('error','invalid-store');end if;
 select * into r from connector_credentials where tenant_id=t and platform=p_platform and store_ref=p_store_ref and status='active';
 if not found then return jsonb_build_object('status','absent','sendAuthorized',false);end if;
 return jsonb_build_object('status','active','id',r.id,'createdAt',r.created_at,'sendAuthorized',false);
end $$;
revoke all on function store_connector_credential(text,text,text),revoke_connector_credential(bigint),connector_credential_status(text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function store_connector_credential(text,text,text),revoke_connector_credential(bigint),connector_credential_status(text,text) to wakeel_app;
