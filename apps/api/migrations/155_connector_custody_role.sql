-- No login or membership provisioning. Broker deployment is deliberately absent.
do $$begin
 if not exists(select 1 from pg_roles where rolname='wakeel_custody') then create role wakeel_custody nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;end if;
 if exists(select 1 from pg_roles where rolname='wakeel_custody' and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolbypassrls or rolinherit)) or exists(select 1 from pg_auth_members where member='wakeel_custody'::regrole or roleid='wakeel_custody'::regrole) then raise exception 'custody role requires isolated privilege review';end if;
end $$;
grant usage on schema public to wakeel_custody;
revoke all on function connector_quarantine_envelope(bigint,text,text) from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function connector_quarantine_envelope(bigint,text,text) to wakeel_custody;
