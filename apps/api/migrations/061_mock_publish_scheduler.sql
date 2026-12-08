-- Local-only delegated publishing simulator. No provider, network request or real publish status.
-- The owner explicitly sets a bounded authorization window. Every policy edit invalidates
-- queued jobs by generation. Jobs snapshot exact item text/version and never override rejection.
create table tenant_publish_policy (
 tenant_id text primary key references tenants(id), enabled boolean not null default false,
 starts_at timestamptz not null, ends_at timestamptz not null,
 daily_cap integer not null check(daily_cap between 1 and 50),
 generation integer not null default 1, updated_by text not null, updated_at timestamptz not null default now(),
 check(ends_at > starts_at and ends_at <= starts_at + interval '31 days')
);
create unique index if not exists plan_items_tenant_id_id_uq on plan_items(tenant_id,id);
create table mock_publish_jobs (
 id bigserial primary key, tenant_id text not null references tenants(id),
 item_id text not null, item_version integer not null, caption_snapshot text not null,
 policy_generation integer not null, scheduled_at timestamptz not null,
 status text not null default 'queued' check(status in ('queued','simulated','skipped')),
 reason text, simulated_at timestamptz, created_at timestamptz not null default now(),
 foreign key(tenant_id,item_id) references plan_items(tenant_id,id),
 unique(tenant_id,item_id,item_version,policy_generation)
);
create table tenant_publish_policy_audit (
 id bigserial primary key, tenant_id text not null, changed_by text not null,
 old_values jsonb, new_values jsonb not null, created_at timestamptz not null default now()
);
revoke all on tenant_publish_policy, mock_publish_jobs, tenant_publish_policy_audit from public,wakeel_app;

create function publish_owner_check() returns text
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text := current_setting('app.tenant_id',true);
begin
 if not tenant_ctx_valid() or not exists(select 1 from memberships where tenant_id=t and user_id=current_setting('app.user_id',true) and role='owner') then
  raise exception 'live signed owner session required' using errcode='42501';
 end if;
 return t;
end $$;
revoke all on function publish_owner_check() from public;

create function set_mock_publish_policy(p_enabled boolean,p_start timestamptz,p_end timestamptz,p_cap integer) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text := publish_owner_check(); oldv jsonb; newv jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('mock-publish:'||t,0));
 if p_enabled is null or p_start is null or p_end is null or p_cap is null
    or p_end<=p_start or p_end>p_start+interval '31 days' or p_cap<1 or p_cap>50
    or (p_enabled and p_end<=now()) then
  return jsonb_build_object('error','نافذة حتى 31 يومًا وسقف يومي 1..50 وتفعيل صريح مطلوبة');
 end if;
 select to_jsonb(p) into oldv from tenant_publish_policy p where tenant_id=t;
 insert into tenant_publish_policy(tenant_id,enabled,starts_at,ends_at,daily_cap,updated_by)
 values(t,p_enabled,p_start,p_end,p_cap,current_setting('app.user_id'))
 on conflict(tenant_id) do update set enabled=excluded.enabled,starts_at=excluded.starts_at,
 ends_at=excluded.ends_at,daily_cap=excluded.daily_cap,generation=tenant_publish_policy.generation+1,
 updated_by=excluded.updated_by,updated_at=now();
 select to_jsonb(p) into newv from tenant_publish_policy p where tenant_id=t;
 insert into tenant_publish_policy_audit(tenant_id,changed_by,old_values,new_values)
 values(t,current_setting('app.user_id'),oldv,newv);
 return jsonb_build_object('policy',newv,'simulated',true);
end $$;
revoke all on function set_mock_publish_policy(boolean,timestamptz,timestamptz,integer) from public;
grant execute on function set_mock_publish_policy(boolean,timestamptz,timestamptz,integer) to wakeel_app;

create function get_mock_publish_state() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text := publish_owner_check();
begin
 return jsonb_build_object('simulated',true,'policy',(select to_jsonb(p) from tenant_publish_policy p where tenant_id=t),
 'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by j.id desc) from
 (select * from mock_publish_jobs where tenant_id=t order by id desc limit 100) j),'[]'::jsonb));
end $$;
revoke all on function get_mock_publish_state() from public;
grant execute on function get_mock_publish_state() to wakeel_app;

create function enqueue_mock_publish_plan(p_plan text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text := publish_owner_check(); p tenant_publish_policy%rowtype; n integer;
begin
 perform pg_advisory_xact_lock(hashtextextended('mock-publish:'||t,0));
 select * into p from tenant_publish_policy where tenant_id=t;
 if not found or not p.enabled or p.ends_at<=now() then return jsonb_build_object('error','تفويض محاكاة ساري مطلوب'); end if;
 perform 1 from content_plans where id=p_plan and tenant_id=t for update;
 if not found then return jsonb_build_object('error','خطة غير موجودة','status404',true); end if;
 insert into mock_publish_jobs(tenant_id,item_id,item_version,caption_snapshot,policy_generation,scheduled_at)
 select t,i.id,i.version,i.caption,p.generation,
 ((cp.week_start+i.day_index)::text||' 18:00')::timestamp at time zone 'Africa/Cairo'
 from plan_items i join content_plans cp on cp.id=i.plan_id and cp.tenant_id=i.tenant_id
 where i.tenant_id=t and i.plan_id=p_plan and i.status in ('pending','approved','scheduled')
 and ((cp.week_start+i.day_index)::text||' 18:00')::timestamp at time zone 'Africa/Cairo' >= greatest(p.starts_at,now())
 and ((cp.week_start+i.day_index)::text||' 18:00')::timestamp at time zone 'Africa/Cairo' < p.ends_at
 on conflict do nothing;
 get diagnostics n=row_count;
 return jsonb_build_object('queued',n,'simulated',true,'note','طابور محلي فقط، ليس نشرًا خارجيًا');
end $$;
revoke all on function enqueue_mock_publish_plan(text) from public;
grant execute on function enqueue_mock_publish_plan(text) to wakeel_app;

create function run_mock_publish_due() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text := publish_owner_check(); p tenant_publish_policy%rowtype; j mock_publish_jobs%rowtype;
 i plan_items%rowtype; n integer:=0; skipped integer:=0; recent integer; why text; planid text;
begin
 perform pg_advisory_xact_lock(hashtextextended('mock-publish:'||t,0));
 select * into p from tenant_publish_policy where tenant_id=t;
 for j in select * from mock_publish_jobs where tenant_id=t and status='queued' and scheduled_at<=now() order by scheduled_at,id limit 100 loop
  why:=null;
  if p.tenant_id is null or not p.enabled then why:='disabled';
  elsif p.generation<>j.policy_generation then why:='policy-changed';
  elsif now()<p.starts_at or now()>=p.ends_at or j.scheduled_at<p.starts_at or j.scheduled_at>=p.ends_at then why:='outside-window';
  end if;
  select plan_id into planid from plan_items where tenant_id=t and id=j.item_id;
  perform 1 from content_plans where id=planid and tenant_id=t for update;
  select * into i from plan_items where tenant_id=t and id=j.item_id for update;
  if why is null and (i.id is null or i.version<>j.item_version or i.caption is distinct from j.caption_snapshot or i.status='rejected') then why:='content-changed-or-rejected'; end if;
  if why is null and exists(select 1 from mock_publish_jobs oldjob where oldjob.tenant_id=t and oldjob.item_id=j.item_id and oldjob.item_version=j.item_version and oldjob.status='simulated') then why:='already-simulated'; end if;
  if why is null then
   select count(*) into recent from mock_publish_jobs where tenant_id=t and status='simulated'
   and (simulated_at at time zone 'Africa/Cairo')::date=(now() at time zone 'Africa/Cairo')::date;
   if recent>=p.daily_cap then why:='daily-cap'; end if;
  end if;
  if why is null then
   update mock_publish_jobs set status='simulated',simulated_at=now(),reason='local-mock-only' where id=j.id;
   n:=n+1;
  else
   update mock_publish_jobs set status='skipped',reason=why where id=j.id;
   skipped:=skipped+1;
  end if;
 end loop;
 return jsonb_build_object('simulated',true,'processed',n,'skipped',skipped,'note','محاكاة محلية بلا إرسال خارجي');
end $$;
revoke all on function run_mock_publish_due() from public;
grant execute on function run_mock_publish_due() to wakeel_app;
-- A content version can be simulated once even across policy generations.
create unique index mock_publish_once_per_version on mock_publish_jobs(tenant_id,item_id,item_version) where status='simulated';
