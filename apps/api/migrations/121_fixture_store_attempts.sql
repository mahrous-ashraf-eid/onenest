-- Synthetic durable coordinator only. No remote calls, merchant orders or credentials.
create table fixture_store_attempts(
 tenant_id text not null references tenants(id),id uuid not null default gen_random_uuid(),intent_key uuid not null,
 envelope jsonb, fingerprint text, stock_authority text not null check(stock_authority in('local','remote-store')),
 creator text not null default 'system:harness' check(creator='system:harness'), reviewer text,
 state text not null default 'prepared' check(state in('prepared','claimed','uncertain','confirmed','mirrored','quarantined','erased')),
 generation integer not null default 1 check(generation>0),fence uuid,lease_until timestamptz,
 receipt jsonb,remote_id text,payment text not null default 'unknown' check(payment in('unknown','unpaid')),
 erased_at timestamptz,created_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,id),unique(tenant_id,intent_key)
);
create unique index fixture_store_remote_once on fixture_store_attempts(tenant_id,(envelope->>'account'),(envelope->>'store'),remote_id) where remote_id is not null;
revoke all on fixture_store_attempts from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
alter table fixture_store_attempts enable row level security;
alter table fixture_store_attempts force row level security;
create policy fixture_store_owner on fixture_store_attempts using(current_user='wakeel') with check(current_user='wakeel');
-- Recursive canonicalization agrees with the plain-data snapshot: NFC and +0,
-- integer decimal encoding, preserving array order. Only JSON, never JS objects.
create function fs_canonical(j jsonb) returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$declare r jsonb;begin
 case jsonb_typeof(j)
 when 'string' then return to_jsonb(normalize(j#>>'{}',NFC));
 when 'number' then return to_jsonb(trim_scale((j#>>'{}')::numeric));
 when 'array' then select coalesce(jsonb_agg(public.fs_canonical(value) order by ord),'[]') into r from jsonb_array_elements(j) with ordinality a(value,ord);return r;
 when 'object' then select coalesce(jsonb_object_agg(key,public.fs_canonical(value)),'{}') into r from jsonb_each(j);return r;
 else return j;end case;end$$;
create function fs_text(v text,m integer) returns boolean language sql immutable set search_path=pg_catalog,pg_temp as $$select v is not null and length(v)+(select count(*) from regexp_split_to_table(v,'') c where ascii(c)>65535)<=m and length(v)>0 and v!~'[[:cntrl:]]' and v!~'[­؀-؅؜۝܏࢐࢑࣢᠎​-‏‪-‮⁠-⁯﻿￹-￻]' and v!~'^[[:space:]   -   　﻿]|[[:space:]   -   　﻿]$'$$;
create function fs_envelope(j jsonb) returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$declare x jsonb;v jsonb;k text;n numeric:=0;begin
 if j is null or octet_length(j::text)>100000 then raise exception 'invalid fixture envelope' using errcode='22023';end if;x:=public.fs_canonical(j);
 if not public.fixture_keys(x,array['account','store','customer','cart','currency','rounding','shippingMinor','taxMinor','totalMinor','stockAuthority','consent']) or not public.fixture_keys(x->'customer',array['name','phone','address']) or not public.fixture_keys(x->'consent',array['mode','version','reference','confirmed']) then raise exception 'invalid fixture keys' using errcode='22023';end if;
 foreach k in array array['account','store'] loop if jsonb_typeof(x->k) is distinct from 'string' or not public.fs_text(x->>k,200) then raise exception 'invalid store identity' using errcode='22023';end if;end loop;
 if jsonb_typeof(x#>'{customer,name}') is distinct from 'string' or not public.fs_text(x#>>'{customer,name}',120) or jsonb_typeof(x#>'{customer,address}') is distinct from 'string' or not public.fs_text(x#>>'{customer,address}',1000) or jsonb_typeof(x#>'{customer,phone}') is distinct from 'string' or (x#>>'{customer,phone}')!~'^\+[1-9][0-9]{6,14}$' or x->>'currency' is distinct from 'EGP' or x->>'rounding' is distinct from 'integer-minor-exact' or x->>'stockAuthority' not in('local','remote-store') then raise exception 'invalid customer or terms' using errcode='22023';end if;
 if jsonb_typeof(x->'cart') is distinct from 'array' then raise exception 'invalid cart' using errcode='22023';end if;
 if jsonb_array_length(x->'cart') not between 1 and 100 then raise exception 'invalid cart size' using errcode='22023';end if;
 for v in select value from jsonb_array_elements(x->'cart') loop
 if not public.fixture_keys(v,array['product','quantity','unitMinor']) or jsonb_typeof(v->'product') is distinct from 'string' or not public.fs_text(v->>'product',200) or jsonb_typeof(v->'quantity') is distinct from 'number' or (v->>'quantity')!~'^[0-9]+$' or (v->>'quantity')::numeric not between 1 and 10000 or jsonb_typeof(v->'unitMinor') is distinct from 'number' or (v->>'unitMinor')!~'^[0-9]+$' or (v->>'unitMinor')::numeric not between 0 and 999999999 then raise exception 'invalid cart line' using errcode='22023';end if;n:=n+(v->>'quantity')::numeric*(v->>'unitMinor')::numeric;end loop;
 if(select count(distinct value->>'product') from jsonb_array_elements(x->'cart'))<>jsonb_array_length(x->'cart') then raise exception 'duplicate product' using errcode='22023';end if;
 foreach k in array array['shippingMinor','taxMinor','totalMinor'] loop if jsonb_typeof(x->k) is distinct from 'number' or (x->>k)!~'^[0-9]+$' or (x->>k)::numeric not between 0 and 999999999 then raise exception 'invalid minor money' using errcode='22023';end if;end loop;
 if n+(x->>'shippingMinor')::numeric+(x->>'taxMinor')::numeric<>(x->>'totalMinor')::numeric then raise exception 'total mismatch' using errcode='22023';end if;
 if x#>>'{consent,mode}' is distinct from 'harness-fixture' or x#>'{consent,confirmed}' is distinct from 'true'::jsonb or jsonb_typeof(x#>'{consent,version}') is distinct from 'string' or not public.fs_text(x#>>'{consent,version}',80) or jsonb_typeof(x#>'{consent,reference}') is distinct from 'string' or not public.fs_text(x#>>'{consent,reference}',120) then raise exception 'fixture consent required' using errcode='22023';end if;
 return x;end$$;
create function fs_prepare(k uuid,j jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare t text:=public.outbound_owner_boundary();x jsonb:=public.fs_envelope(j);f text;r public.fixture_store_attempts%rowtype;begin
 if k is null then raise exception 'opaque intent required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('fs:'||t,0));perform public.outbound_owner_boundary();
 f:=encode(sha256(convert_to(jsonb_build_array('fs-v1',t,k,x)::text,'UTF8')),'hex');
 select * into r from public.fixture_store_attempts where tenant_id=t and intent_key=k for update;
 if found then if r.erased_at is not null then return jsonb_build_object('state','erased');end if;if r.created_at<=clock_timestamp()-interval '30 days' then raise exception 'fixture PII expired: erase required' using errcode='22023';end if;if r.fingerprint<>f then raise exception 'intent conflict' using errcode='22023';end if;return jsonb_build_object('id',r.id,'state',r.state,'generation',r.generation,'fingerprint',f,'fixture',true);end if;
 if(select count(*) from public.fixture_store_attempts where tenant_id=t)>=500 then raise exception 'fixture retention cap' using errcode='54000';end if;
 insert into public.fixture_store_attempts(tenant_id,intent_key,envelope,fingerprint,stock_authority) values(t,k,x,f,x->>'stockAuthority') returning * into r;
 return jsonb_build_object('id',r.id,'state',r.state,'generation',r.generation,'fingerprint',f,'fixture',true);end$$;
create function fs_transition(p_id uuid,p_generation integer,p_action text,p_fence uuid default null,p_receipt jsonb default null) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare t text:=public.outbound_owner_boundary();r public.fixture_store_attempts%rowtype;q jsonb;begin
 perform pg_advisory_xact_lock(hashtextextended('fs:'||t,0));select * into r from public.fixture_store_attempts where tenant_id=t and id=p_id for update;perform public.outbound_owner_boundary();
 if not found or r.id is null then return jsonb_build_object('error','not-found');end if;
 if r.erased_at is not null then return jsonb_build_object('state','erased','fixture',true);end if;
 if p_action='erase' then update public.fixture_store_attempts set envelope=null,fingerprint=null,receipt=null,remote_id=null,reviewer=null,state='erased',generation=generation+1,fence=null,lease_until=null,erased_at=clock_timestamp() where tenant_id=t and id=r.id;return jsonb_build_object('state','erased','fixture',true);end if;
 if r.created_at<=clock_timestamp()-interval '30 days' then raise exception 'fixture PII expired: erase required' using errcode='22023';end if;
 if r.state='claimed' and r.lease_until<=clock_timestamp() then update public.fixture_store_attempts set state='uncertain',generation=generation+1,fence=null,lease_until=null where tenant_id=t and id=r.id;return jsonb_build_object('state','uncertain','retrySafe',false,'fixture',true);end if;
 if p_generation is null or r.generation<>p_generation then return jsonb_build_object('error','stale-generation');end if;
 if p_action='claim' and r.state='prepared' then update public.fixture_store_attempts set state='claimed',generation=generation+1,fence=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds' where tenant_id=t and id=r.id returning * into r;
 elsif p_action='unknown' and r.state='claimed' and p_fence is not null and p_fence=r.fence then update public.fixture_store_attempts set state='uncertain',generation=generation+1,fence=null,lease_until=null where tenant_id=t and id=r.id returning * into r;
 elsif p_action='receipt' and r.state in('confirmed','mirrored') then
 if r.receipt is distinct from p_receipt and r.state='mirrored' then return jsonb_build_object('state','mirrored','error','receipt-conflict','fixture',true,'executionAuthorized',false);end if;
 if r.receipt is distinct from p_receipt then update public.fixture_store_attempts set state='quarantined',generation=generation+1,reviewer=null where tenant_id=t and id=r.id returning * into r;end if;
 elsif p_action='receipt' and r.state='claimed' and p_fence is not null and p_fence=r.fence then
 q:=p_receipt;
 if q is null or octet_length(q::text)>3000 or jsonb_typeof(q->'payment') is distinct from 'string' or length(q->>'payment')>40 or not public.fixture_keys(q,array['account','store','intent','fingerprint','remoteId','payment','mode']) or q->>'mode' is distinct from 'synthetic' or q->>'account' is distinct from r.envelope->>'account' or q->>'store' is distinct from r.envelope->>'store' or q->>'intent' is distinct from r.intent_key::text or q->>'fingerprint' is distinct from r.fingerprint or jsonb_typeof(q->'remoteId') is distinct from 'string' or not public.fs_text(q->>'remoteId',200) or exists(select 1 from public.fixture_store_attempts where tenant_id=t and envelope->>'account'=r.envelope->>'account' and envelope->>'store'=r.envelope->>'store' and remote_id=q->>'remoteId' and id<>r.id) then
 update public.fixture_store_attempts set state='quarantined',generation=generation+1,fence=null,lease_until=null where tenant_id=t and id=r.id returning * into r;
 else update public.fixture_store_attempts set state='confirmed',receipt=jsonb_build_object('account',q->>'account','store',q->>'store','intent',q->>'intent','fingerprint',q->>'fingerprint','remoteId',q->>'remoteId','payment',q->>'payment','mode','synthetic'),remote_id=q->>'remoteId',payment=case when q->>'payment'='unpaid' then 'unpaid' else 'unknown' end,fence=null,lease_until=null where tenant_id=t and id=r.id returning * into r;end if;
 elsif p_action='review' and r.state='confirmed' then update public.fixture_store_attempts set state='mirrored',generation=generation+1,reviewer=current_setting('app.user_id') where tenant_id=t and id=r.id returning * into r;
 else return jsonb_build_object('state',r.state,'error','transition-denied','retrySafe',false,'fixture',true);end if;
 return jsonb_build_object('id',r.id,'state',r.state,'generation',r.generation,'fence',r.fence,'payment',r.payment,'fixture',true,'retrySafe',false,'executionAuthorized',false);end$$;
-- Owner-triggered bounded PII cleanup. Retain opaque replay tombstones, never reopen.
create function fs_cleanup() returns integer language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare t text:=public.outbound_owner_boundary();n integer;begin
 perform pg_advisory_xact_lock(hashtextextended('fs:'||t,0));perform public.outbound_owner_boundary();
 update public.fixture_store_attempts set envelope=null,fingerprint=null,receipt=null,remote_id=null,reviewer=null,state='erased',generation=generation+1,fence=null,lease_until=null,erased_at=clock_timestamp() where tenant_id=t and id in(select id from public.fixture_store_attempts where tenant_id=t and erased_at is null and created_at<=clock_timestamp()-interval '30 days' order by created_at,id limit 200 for update);get diagnostics n=row_count;return n;end$$;
revoke all on function fs_canonical(jsonb),fs_text(text,integer),fs_envelope(jsonb),fs_prepare(uuid,jsonb),fs_transition(uuid,integer,text,uuid,jsonb),fs_cleanup() from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function fs_prepare(uuid,jsonb),fs_transition(uuid,integer,text,uuid,jsonb),fs_cleanup() to wakeel_app;
