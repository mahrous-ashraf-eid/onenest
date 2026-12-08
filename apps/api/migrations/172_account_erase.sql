-- Account erasure. The runtime roles have no DELETE on ledgers and most tenant tables on purpose,
-- so erasure is one narrow definer function. It needs a live session of the user (the app role
-- cannot read sessions), refuses platform operators, and removes only tenants where the user is
-- the sole owner. Everything runs in one transaction: any failure rolls back all of it.
create or replace function erase_account(p_user text, p_session text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text; tid text; tenants_gone text[] := '{}'; pend text[]; nxt text[]; progress boolean; n int;
  trg record; anonymized boolean := false;
begin
  if not exists (select 1 from sessions s where s.token = p_session and s.user_id = p_user and s.revoked_at is null and s.expires_at > now()) then
    raise exception 'erase_account: invalid session' using errcode = '28000';
  end if;
  if exists (select 1 from users where id = p_user and is_platform_admin) then
    raise exception 'erase_account: operator accounts cannot be erased here' using errcode = '42501';
  end if;
  select coalesce(array_agg(m.tenant_id), '{}') into tenants_gone from memberships m
   where m.user_id = p_user and m.role = 'owner'
     and not exists (select 1 from memberships o where o.tenant_id = m.tenant_id and o.role = 'owner' and o.user_id <> p_user);
  -- unlock the immutability triggers only for the erased tenants' fixture history
  for trg in select * from (values ('fixture_catalog_snapshots','fixture_snapshot_immutable'),('fixture_catalog_reports','fixture_report_immutable')) v(tbl, tg) loop
    execute format('alter table %I disable trigger %I', trg.tbl, trg.tg);
  end loop;
  if array_length(tenants_gone, 1) is not null then
    select array_agg(c.table_name::text) into pend from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'tenant_id';
    progress := true;
    while coalesce(array_length(pend, 1), 0) > 0 and progress loop
      progress := false; nxt := '{}';
      foreach t in array pend loop
        begin
          execute format('delete from %I where tenant_id = any($1)', t) using tenants_gone;
          progress := true;
        exception when foreign_key_violation then
          nxt := nxt || t;
        end;
      end loop;
      pend := nxt;
    end loop;
    if coalesce(array_length(pend, 1), 0) > 0 then
      raise exception 'erase_account: tables still referenced: %', pend;
    end if;
    delete from tenants where id = any(tenants_gone);
  end if;
  for trg in select * from (values ('fixture_catalog_snapshots','fixture_snapshot_immutable'),('fixture_catalog_reports','fixture_report_immutable')) v(tbl, tg) loop
    execute format('alter table %I enable trigger %I', trg.tbl, trg.tg);
  end loop;
  delete from memberships where user_id = p_user;
  delete from sessions where user_id = p_user;
  begin
    delete from users where id = p_user;
  exception when foreign_key_violation then
    -- the user still authored rows inside someone else's tenant: keep those rows, drop the identity
    update users set email = 'deleted-' || id || '@deleted.invalid', name = '', is_platform_admin = false,
           password_hash = crypt(encode(gen_random_bytes(18), 'hex'), gen_salt('bf')) where id = p_user;
    anonymized := true;
  end;
  return jsonb_build_object('erasedTenants', to_jsonb(tenants_gone), 'userAnonymizedOnly', anonymized);
end $$;
revoke all on function erase_account(text, text) from public;
grant execute on function erase_account(text, text) to wakeel_app;
