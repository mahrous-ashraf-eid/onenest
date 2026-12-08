-- Platform-owner price editor. Overrides on top of config.mjs defaults. Only wakeel_platform can write.
create table platform_prices(key text primary key check(key ~ '^(action:[a-z-]{1,30}|pack:[0-9]{3,5})$'),points numeric(10,2) check(points is null or (points>=0.05 and points<=1000)),egp numeric(10,2) check(egp is null or (egp>=0 and egp<=1000000)),updated_by text,updated_at timestamptz not null default now());
create table platform_price_history(id bigserial primary key,key text not null,old_points numeric(10,2),new_points numeric(10,2),old_egp numeric(10,2),new_egp numeric(10,2),changed_by text not null,changed_at timestamptz not null default now());
grant select on platform_prices to wakeel_app,wakeel_platform;
grant select,insert,update on platform_prices to wakeel_platform;
grant select,insert on platform_price_history to wakeel_platform;
grant usage,select on sequence platform_price_history_id_seq to wakeel_platform;
