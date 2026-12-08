-- Read-only platform investigation, no settlement/retry/release/send authority.
create index operations_investigation on operations(tenant_id,created_at desc,id);
create index outbound_investigation on outbound_ledger(tenant_id,updated_at desc,id);
create function platform_tenant_operations(p_tenant text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$declare j jsonb;begin
 if session_user<>'wakeel_platform' then raise exception 'platform role required' using errcode='42501';end if;
 if not exists(select 1 from public.tenants where id=p_tenant) then return jsonb_build_object('error','مستأجر غير موجود');end if;
 select jsonb_build_object('tenantId',p_tenant,'checkedAt',clock_timestamp(),'readOnly',true,'sendAuthorized',false,
 'operations',coalesce((select jsonb_agg(to_jsonb(x) order by x."createdAt" desc,x.id) from(select id,case when kind in ('caption','content_plan','reply','inference','plan') then kind else 'other' end kind,status,charged_points::text as "chargedPoints",created_at as "createdAt",completed_at as "completedAt",lease_expires_at as "leaseExpiresAt",(status='failed_suspended' or (status='charged' and (lease_expires_at is null or lease_expires_at<clock_timestamp()) and created_at<clock_timestamp()-interval '15 minutes')) as "needsReview" from public.operations where tenant_id=p_tenant order by created_at desc,id limit 51)x),'[]'),
 'outbound',coalesce((select jsonb_agg(to_jsonb(x) order by x."updatedAt" desc,x.id) from(select id::text,state,evidence_mode as "evidenceMode",(hold_reason is not null) as "held",case when hold_reason in ('conflicting-receipts','failure-superseded-by-delivery-evidence') then hold_reason when hold_reason like 'receipt-on-%' then 'receipt-on-terminal-state' when hold_reason is not null then 'other-held-evidence' else null end as "holdCategory",created_at as "createdAt",updated_at as "updatedAt",lease_until as "leaseUntil" from public.outbound_ledger where tenant_id=p_tenant order by updated_at desc,id limit 51)x),'[]'),
 'bookingConflicts',coalesce((select jsonb_agg(to_jsonb(x) order by x."createdAt" desc,x.id) from(select id,status,created_at as "createdAt" from public.booking_reconciliation where tenant_id=p_tenant and status='open' order by created_at desc,id limit 51)x),'[]')) into j;return j;end$$;
revoke all on function platform_tenant_operations(text) from public,wakeel_app,wakeel_auth,wakeel_fixture_review;
grant execute on function platform_tenant_operations(text) to wakeel_platform;
