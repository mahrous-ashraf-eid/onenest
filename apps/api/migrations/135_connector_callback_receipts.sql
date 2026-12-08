-- Sanitized callback disposition only. No authorization code/token is retained.
alter table connector_auth_attempts add column disposition text check(disposition in('denied','code-received'));
create function record_connector_callback(p_state text,p_flow text,p_binding text,p_disposition text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb;begin
 if p_disposition is null or p_disposition not in('denied','code-received') then return jsonb_build_object('error','invalid-auth-disposition');end if;
 r:=claim_connector_auth(p_state,p_flow,p_binding);
 if r ? 'error' then return r;end if;
 if (r->>'claimed')::boolean is distinct from true then raise exception 'unverified callback claim';end if;
 update connector_auth_attempts set disposition=p_disposition where id=(r->>'attemptId')::bigint and status='claimed';
 if not found then raise exception 'callback receipt unavailable';end if;
 return r;
end $$;
create function connector_callback_status(p_id bigint,p_flow text,p_binding text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=outbound_owner_boundary();r connector_auth_attempts%rowtype;begin
 select * into r from connector_auth_attempts where id=p_id and tenant_id=t;
 if not found or r.owner_id is distinct from current_setting('app.user_id') or r.session_hash is distinct from current_setting('app.session_hash') or r.flow is distinct from p_flow or r.binding_hash is distinct from p_binding then return jsonb_build_object('error','auth-attempt-not-found');end if;
 return jsonb_build_object('attemptId',r.id,'status',case
 when r.disposition='denied' then 'denied'
 when r.disposition='code-received' then 'exchange-not-implemented'
 when r.status='claimed' then 'claimed-unresolved'
 when r.expires_at<=clock_timestamp() then 'expired' else 'pending' end,
 'connectionEstablished',false);
end $$;
revoke all on function record_connector_callback(text,text,text,text),connector_callback_status(bigint,text,text) from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function record_connector_callback(text,text,text,text),connector_callback_status(bigint,text,text) to wakeel_app;
-- Keep the primitive internal so runtime callers cannot create disposition-less claims.
revoke all on function claim_connector_auth(text,text,text) from wakeel_app;
