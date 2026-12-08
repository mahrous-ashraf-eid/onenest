-- Authorization-attempt correlation only. No token, credential, asset or worker.
create table connector_auth_attempts(
 id bigserial primary key,tenant_id text not null references tenants(id),
 owner_id text not null,session_hash text not null,flow text not null,
 binding_hash text not null,state_hash text not null unique,
 status text not null default 'pending' check(status in('pending','claimed')),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,claimed_at timestamptz
);
alter table connector_auth_attempts enable row level security;
alter table connector_auth_attempts force row level security;
create policy connector_auth_attempts_owner on connector_auth_attempts using(current_user='wakeel') with check(current_user='wakeel');
create index connector_auth_attempts_tenant on connector_auth_attempts(tenant_id,created_at);
revoke all on connector_auth_attempts from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
create function begin_connector_auth(p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); raw_state text; attempt bigint;begin
 if p_flow is null or p_flow not in('facebook-business','instagram-login') or p_binding is null or p_binding !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error','invalid-auth-binding');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));
 perform outbound_owner_boundary();
 if (select count(*) from connector_auth_attempts where tenant_id=t)>=1000 or
 (select count(*) from connector_auth_attempts where tenant_id=t and status='pending' and expires_at>clock_timestamp())>=20 then return jsonb_build_object('error','auth-attempt-quota');end if;
 raw_state:=encode(gen_random_bytes(32),'hex');
 insert into connector_auth_attempts(tenant_id,owner_id,session_hash,flow,binding_hash,state_hash,expires_at)
 values(t,current_setting('app.user_id'),current_setting('app.session_hash'),p_flow,p_binding,encode(digest(raw_state,'sha256'),'hex'),clock_timestamp()+interval '10 minutes') returning id into attempt;
 return jsonb_build_object('attemptId',attempt,'state',raw_state,'expiresIn',600,'connectionEstablished',false);
end $$;
create function claim_connector_auth(p_state text,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 if p_state is null or p_state !~ '^[0-9a-f]{64}$' or p_flow is null or p_flow not in('facebook-business','instagram-login') or p_binding is null or p_binding !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error','invalid-auth-attempt');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));
 perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where tenant_id=t and state_hash=encode(digest(p_state,'sha256'),'hex') for update;
 perform outbound_owner_boundary();
 if r.id is null or r.owner_id<>current_setting('app.user_id') or r.session_hash<>current_setting('app.session_hash') or r.flow<>p_flow or r.binding_hash<>p_binding or r.status<>'pending' or r.expires_at<=clock_timestamp() then return jsonb_build_object('error','invalid-auth-attempt');end if;
 update connector_auth_attempts set status='claimed',claimed_at=clock_timestamp() where id=r.id;
 return jsonb_build_object('attemptId',r.id,'claimed',true,'connectionEstablished',false);
end $$;
revoke all on function begin_connector_auth(text,text),claim_connector_auth(text,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function begin_connector_auth(text,text),claim_connector_auth(text,text,text) to wakeel_app;
