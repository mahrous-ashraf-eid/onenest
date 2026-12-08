-- New bcrypt secrets never exceed72UTF8bytes. Preserve existing login compatibility.
create or replace function login_user(p_email text,p_password text,p_token_hash text)
returns table(user_id text,must_change_password boolean)
language plpgsql security definer set search_path=public,pg_temp as $$
declare u users%rowtype; matched boolean;
-- Cost6 matches existing gen_salt('bf') default; not a claim of constant wall time.
c_dummy constant text := '$2a$06$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
begin
 if session_user<>'wakeel_auth' then raise exception 'login_user: role not authorized'; end if;
 select * into u from users where email=lower(trim(p_email));
 matched := crypt(coalesce(p_password,''),coalesce(u.password_hash,c_dummy))=u.password_hash;
 if not coalesce(matched,false) then return; end if;
 -- Legacy long passwords retain access only to change-password until bounded reset.
 if u.legacy_salt is null and octet_length(p_password)>72 then
  update users set must_change_password=true where id=u.id;
  u.must_change_password:=true;
 end if;
 insert into sessions(token,user_id,expires_at) values(p_token_hash,u.id,now()+interval '7 days');
 return query select u.id,u.must_change_password;
end $$;
create or replace function change_password(p_user_id text,p_current_password text,p_new_password text,p_token_hash text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare u users%rowtype;
begin
 if session_user<>'wakeel_auth' then raise exception 'change_password: role not authorized'; end if;
 if p_new_password is null or length(p_new_password)<8 or octet_length(p_new_password)>72 then return false; end if;
 select * into u from users where id=p_user_id for update;
 if not found then return false; end if;
 if crypt(coalesce(p_current_password,''),u.password_hash) is distinct from u.password_hash then return false; end if;
 update users set password_hash=crypt(p_new_password,gen_salt('bf')),must_change_password=false,legacy_salt=null where id=p_user_id;
 update sessions set revoked_at=now() where user_id=p_user_id and revoked_at is null;
 insert into sessions(token,user_id,expires_at) values(p_token_hash,p_user_id,now()+interval '7 days');
 return true;
end $$;
