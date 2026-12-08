-- صلاحية الجلسات وإلغاؤها
alter table sessions add column if not exists expires_at timestamptz;
alter table sessions add column if not exists revoked_at timestamptz;
update sessions set expires_at = created_at + interval '7 days' where expires_at is null;
alter table sessions alter column expires_at set not null;
create index if not exists sessions_user_idx on sessions (user_id);
