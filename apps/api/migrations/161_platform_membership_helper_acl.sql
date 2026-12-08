-- Platform read policies use the same session-bound helpers. Explicit, not PUBLIC.
grant execute on function is_tenant_member(text,text),is_tenant_owner(text,text) to wakeel_platform;
