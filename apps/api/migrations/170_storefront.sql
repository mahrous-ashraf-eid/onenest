-- First-party OneNest storefront. Default OFF. Orders enter through a local-simulation channel,
-- so they pass the same gates as every channel order (price recompute, stock check, address, caps) and
-- land as summary orders: stock only drops when the owner confirms.
create table if not exists store_settings (
  tenant_id text primary key references tenants(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,29}$'),
  enabled boolean not null default false,
  channel_id text references tenant_channels(id),
  title text not null default '' check (char_length(title) <= 80),
  updated_at timestamptz not null default now()
);
create table if not exists store_blocked_phones (
  tenant_id text not null references tenants(id) on delete cascade,
  phone text not null check (phone ~ '^01[0-9]{9}$'),
  created_at timestamptz not null default now(),
  primary key (tenant_id, phone)
);
alter table store_settings enable row level security;
alter table store_settings force row level security;
alter table store_blocked_phones enable row level security;
alter table store_blocked_phones force row level security;
drop policy if exists store_settings_signed on store_settings;
create policy store_settings_signed on store_settings for all using (
  current_user in ('wakeel','wakeel_platform') or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel','wakeel_platform') or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
drop policy if exists store_blocked_signed on store_blocked_phones;
create policy store_blocked_signed on store_blocked_phones for all using (
  current_user in ('wakeel','wakeel_platform') or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel','wakeel_platform') or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
grant select, insert, update on store_settings to wakeel_app;
grant select, insert, delete on store_blocked_phones to wakeel_app;

-- Anonymous lookups: only these three functions, only for the auth role, and only for stores the owner switched on.
create or replace function store_resolve(p_slug text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'store_resolve: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  return (select json_build_object('tenantId', s.tenant_id, 'channelId', s.channel_id, 'title', coalesce(nullif(s.title,''), t.business_name))
            from store_settings s join tenants t on t.id = s.tenant_id
            join tenant_channels ch on ch.id = s.channel_id and ch.status = 'active' and ch.kind = 'local-simulation'
           where s.slug = p_slug and s.enabled);
end $$;
create or replace function store_catalog(p_slug text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_t text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'store_catalog: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  select tenant_id into v_t from store_settings where slug = p_slug and enabled;
  if v_t is null then return null; end if;
  return coalesce((select json_agg(x) from (
    select id, title, price::float8 as price, (stock > 0) as available
      from products where tenant_id = v_t and status = 'active' order by created_at desc limit 100) x), '[]'::json);
end $$;
create or replace function store_phone_check(p_tenant text, p_phone text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_auth' then raise exception 'store_phone_check: role not authorized' using errcode = '42501'; end if;
  perform set_config('app.is_platform', 'on', true);
  return json_build_object(
    'blocked', exists (select 1 from store_blocked_phones where tenant_id = p_tenant and phone = p_phone),
    'recent', (select count(*)::int from orders where tenant_id = p_tenant and phone = p_phone and created_at > now() - interval '24 hours'));
end $$;
revoke all on function store_resolve(text), store_catalog(text), store_phone_check(text, text) from public;
grant execute on function store_resolve(text), store_catalog(text), store_phone_check(text, text) to wakeel_auth;
