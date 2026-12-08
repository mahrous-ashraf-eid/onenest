-- Fixture definer-owned table policies use session-bound helpers, never PUBLIC access.
grant execute on function is_tenant_member(text,text),is_tenant_owner(text,text) to wakeel_fixture_review;
