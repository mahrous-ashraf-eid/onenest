-- Store webhook authentication is bound to the exact config used for HMAC.
alter table store_connection_config add column revision uuid not null default gen_random_uuid();
create function bump_store_config_revision() returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$begin new.revision:=gen_random_uuid();return new;end$$;
revoke all on function bump_store_config_revision() from public;
create trigger store_config_revision before update on store_connection_config for each row execute function bump_store_config_revision();
create or replace function get_store_connection_config(p_channel_id text) returns json
language plpgsql security definer set search_path=public,pg_temp as $$begin
 if session_user<>'wakeel_auth' then raise exception 'role not authorized' using errcode='42501';end if;
 perform set_config('app.is_platform','on',true);
 return(select json_build_object('platform',sc.platform,'storeId',sc.store_id,'webhookSecret',sc.webhook_secret,'revision',sc.revision::text)
 from store_connection_config sc join tenant_channels ch on ch.id=sc.channel_id where sc.channel_id=p_channel_id and ch.status='active');
end$$;
create function issue_store_channel_context(p_channel_id text,p_revision text) returns text
language plpgsql security definer set search_path=public,pg_temp as $$declare t text;s text;begin
 if session_user<>'wakeel_auth' then raise exception 'role not authorized' using errcode='42501';end if;
 perform set_config('app.is_platform','on',true);
 select ch.tenant_id into t from tenant_channels ch join store_connection_config sc on sc.channel_id=ch.id where ch.id=p_channel_id and ch.status='active' and sc.revision::text=p_revision;
 if not found then return null;end if;
 select value into s from db_secrets where key='tenant_ctx';
 return t||':store.'||p_revision||'.'||encode(hmac('store:'||p_channel_id||':'||t||':'||p_revision,s,'sha256'),'hex');
end$$;
revoke all on function issue_store_channel_context(text,text) from public,wakeel_app,wakeel_platform,wakeel_fixture_review;
grant execute on function issue_store_channel_context(text,text) to wakeel_auth;
revoke all on function issue_store_channel_context(text) from wakeel_auth;
create or replace function tenant_channel_ctx_valid() returns boolean
language plpgsql stable security definer set search_path=public,pg_temp as $$declare t text;s text;sig text:=current_setting('app.tenant_sig',true);rev text;begin
 select tenant_id into t from tenant_channels where id=current_setting('app.channel_id',true) and status='active';
 if not found or t is distinct from current_setting('app.tenant_id',true) or sig is null then return false;end if;
 select value into s from db_secrets where key='tenant_ctx';
 if sig like 'meta.%' then
  select revision::text into rev from channel_meta_config where channel_id=current_setting('app.channel_id',true);
  if not found then return false;end if;
  return sig='meta.'||rev||'.'||encode(hmac('meta:'||current_setting('app.channel_id',true)||':'||t||':'||rev,s,'sha256'),'hex');
 end if;
 if sig like 'store.%' then
  select revision::text into rev from store_connection_config where channel_id=current_setting('app.channel_id',true);
  if not found then return false;end if;
  return sig='store.'||rev||'.'||encode(hmac('store:'||current_setting('app.channel_id',true)||':'||t||':'||rev,s,'sha256'),'hex');
 end if;
 return sig=encode(hmac('channel:'||current_setting('app.channel_id',true)||':'||t,s,'sha256'),'hex');
end$$;
