-- TOTP for platform operators. Secret is stored encrypted by the app (AES-256-GCM).
-- Reached only through the auth pool (wakeel_auth); no tenant role can read it.
create table if not exists user_mfa (
  user_id text primary key references users(id) on delete cascade,
  secret_enc text not null,
  enabled boolean not null default false,
  last_step bigint not null default 0,
  created_at timestamptz not null default now(),
  enabled_at timestamptz
);
create table if not exists session_mfa (
  session_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  verified_at timestamptz not null default now()
);
revoke all on user_mfa, session_mfa from public;
grant select, insert, update, delete on user_mfa, session_mfa to wakeel_auth;
