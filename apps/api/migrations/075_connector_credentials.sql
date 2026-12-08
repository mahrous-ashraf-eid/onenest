-- Per-tenant connector credential custody, write-only at this stage.
-- Platform API keys (e.g. a merchant's store API key) are encrypted with a
-- server-side pgcrypto key that the application role cannot read. NO function
-- returns plaintext: a future dispatch worker gets a dedicated decrypt path
-- bound to a passed dispatch gate, designed and reviewed separately.

insert into db_secrets (key, value)
 select 'connector_cred', encode(gen_random_bytes(32), 'hex')
 where not exists (select 1 from db_secrets where key = 'connector_cred');

create table connector_credentials (
 id bigserial primary key, tenant_id text not null references tenants(id),
 platform text not null check(platform ~ '^[a-z0-9-]{2,30}$'),
 store_ref text not null check(length(store_ref) between 1 and 200 and store_ref !~ '[[:space:]]'),
 credential_enc bytea not null,
 status text not null default 'active' check(status in ('active','revoked')),
 created_at timestamptz not null default clock_timestamp(), rotated_at timestamptz
);
-- One active credential per tenant+platform+store.
create unique index connector_one_active on connector_credentials(tenant_id,platform,store_ref) where status='active';
revoke all on connector_credentials from public,wakeel_app;

create function store_connector_credential(p_platform text,p_store_ref text,p_secret text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); k text; nid bigint;
begin
 if p_secret is null or length(p_secret) not between 8 and 500 then return jsonb_build_object('error','invalid-secret'); end if;
 perform pg_advisory_xact_lock(hashtextextended('connector:'||t,0));
 perform outbound_owner_boundary();
 select value into k from db_secrets where key='connector_cred';
 update connector_credentials set status='revoked',rotated_at=clock_timestamp()
  where tenant_id=t and platform=p_platform and store_ref=p_store_ref and status='active';
 insert into connector_credentials(tenant_id,platform,store_ref,credential_enc)
  values(t,p_platform,p_store_ref,pgp_sym_encrypt(p_secret,k)) returning id into nid;
 return jsonb_build_object('id',nid,'platform',p_platform,'storeRef',p_store_ref,'status','active','sendAuthorized',false);
end $$;
revoke all on function store_connector_credential(text,text,text) from public;
grant execute on function store_connector_credential(text,text,text) to wakeel_app;

create function revoke_connector_credential(p_id bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();
begin
 perform pg_advisory_xact_lock(hashtextextended('connector:'||t,0));
 perform outbound_owner_boundary();
 update connector_credentials set status='revoked',rotated_at=clock_timestamp()
  where id=p_id and tenant_id=t and status='active';
 if not found then return jsonb_build_object('error','not-found'); end if;
 return jsonb_build_object('id',p_id,'status','revoked','sendAuthorized',false);
end $$;
revoke all on function revoke_connector_credential(bigint) from public;
grant execute on function revoke_connector_credential(bigint) to wakeel_app;

-- Status WITHOUT any secret material: existence, recency and rotation only.
create function connector_credential_status(p_platform text,p_store_ref text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r connector_credentials%rowtype;
begin
 select * into r from connector_credentials
  where tenant_id=t and platform=p_platform and store_ref=p_store_ref and status='active';
 if not found then return jsonb_build_object('status','absent','sendAuthorized',false); end if;
 return jsonb_build_object('status','active','id',r.id,'createdAt',r.created_at,'sendAuthorized',false);
end $$;
revoke all on function connector_credential_status(text,text) from public;
grant execute on function connector_credential_status(text,text) to wakeel_app;
