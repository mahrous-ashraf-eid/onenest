-- Short transaction-only authority boundary for explicit owner summary revision.
-- No broad permission on the internal owner helper or external effects.
create function authorize_order_revision() returns text
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if session_user<>'wakeel_app' then raise exception 'app caller required' using errcode='42501';end if;
 return public.outbound_owner_boundary();
end $$;
revoke all on function authorize_order_revision() from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function authorize_order_revision() to wakeel_app;
