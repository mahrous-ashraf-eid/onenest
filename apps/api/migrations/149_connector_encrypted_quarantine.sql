-- Encrypted quarantine only. No decrypt, verification or activation function.
create table connector_token_quarantine(
 receipt_id text primary key,tenant_id text not null references tenants(id),attempt_id bigint not null unique references connector_auth_attempts(id),
 flow text not null,binding_hash text not null,key_version text not null,envelope jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table connector_token_quarantine enable row level security;
alter table connector_token_quarantine force row level security;
create policy quarantine_owner on connector_token_quarantine using(current_user='wakeel') with check(current_user='wakeel');
revoke all on connector_token_quarantine from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
create function store_connector_quarantine(p_id bigint,p_flow text,p_binding text,p_receipt text,p_version text,p_envelope jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();r connector_auth_attempts%rowtype;begin
 if p_receipt is null or p_receipt !~ '^q_[0-9a-f]{32}$' or p_version is null or p_version !~ '^[A-Za-z0-9_-]{1,60}$' or p_envelope is null or jsonb_typeof(p_envelope)<>'object' or octet_length(p_envelope::text)>65536 or (select count(*) from jsonb_object_keys(p_envelope))<>4 or p_envelope->>'algorithm' is distinct from 'aes-256-gcm' or coalesce(p_envelope->>'iv','') !~ '^[0-9a-f]{24}$' or coalesce(p_envelope->>'tag','') !~ '^[0-9a-f]{32}$' or coalesce(p_envelope->>'ciphertext','') !~ '^[0-9a-f]+$' or length(p_envelope->>'ciphertext') not between 2 and 60000 or length(p_envelope->>'ciphertext')%2<>0 then return jsonb_build_object('error','invalid-quarantine-envelope');end if;
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));perform outbound_owner_boundary();
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t for update;perform outbound_owner_boundary();
 if r.id is null or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 if r.exchange_phase is distinct from 'exchanging' then return jsonb_build_object('error','exchange-not-in-flight');end if;
 if exists(select 1 from connector_token_quarantine where attempt_id=p_id) then return jsonb_build_object('error','quarantine-already-stored');end if;
 insert into connector_token_quarantine(receipt_id,tenant_id,attempt_id,flow,binding_hash,key_version,envelope)values(p_receipt,t,p_id,p_flow,p_binding,p_version,p_envelope);
 return jsonb_build_object('stored',true,'receiptId',p_receipt);
end $$;
revoke all on function store_connector_quarantine(bigint,text,text,text,text,jsonb) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function store_connector_quarantine(bigint,text,text,text,text,jsonb) to wakeel_app;
