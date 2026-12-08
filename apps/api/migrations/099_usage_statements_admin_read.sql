-- 099: كشوف الاستخدام من دفتر الرصيد + اتساع قراءة مشغّل المنصة (P6).
-- كلها قراءات مشتقة محلية من دفاتر موجودة: لا مال حقيقي، لا بوابة دفع، ولا
-- تغيير حالة. كشف الاستخدام لصاحب قسم الفوترة بجلسة موقعة؛ قوائم المشغّل بدور
-- المنصة المستقل (نمط decide_topup في 026): سلطة الدور session_user لا متغير جلسة.

-- كشف استخدام المستأجر: تجميع الخصومات من ledger_entries حسب الإجراء واليوم
-- ضمن نافذة (افتراضيًا 30 يومًا)، مع دفعات الرصيد وحالتها. لا يعرض شيئًا خارج
-- مستأجر الجلسة الموقعة — المستأجر من app.tenant_id لا من معامل.
create or replace function usage_statement(p_from timestamptz default null, p_to timestamptz default null) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
  v_from timestamptz := coalesce(p_from, now() - interval '30 days');
  v_to timestamptz := coalesce(p_to, now());
begin
  if not tenant_ctx_valid() then
    raise exception 'usage_statement: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true)
                    and (role = 'owner' or 'billing' = any(sections))) then
    raise exception 'usage_statement: billing section required' using errcode = '42501';
  end if;
  if v_to <= v_from or v_to > now() + interval '1 day' then
    return json_build_object('error', 'نافذة زمنية غير صالحة');
  end if;
  return json_build_object(
    'from', v_from,
    'to', v_to,
    'totalPoints', coalesce((select sum(points) from ledger_entries
                              where tenant_id = v_tenant and created_at >= v_from and created_at < v_to), 0),
    'byAction', coalesce((select json_agg(row_to_json(a) order by a.points desc) from (
                    select action_key as "actionKey", count(*)::int as "count", sum(points) as points
                      from ledger_entries
                     where tenant_id = v_tenant and created_at >= v_from and created_at < v_to
                     group by action_key) a), '[]'::json),
    'byDay', coalesce((select json_agg(row_to_json(d) order by d.day) from (
                 select date_trunc('day', created_at)::date as day, sum(points) as points, count(*)::int as "count"
                   from ledger_entries
                  where tenant_id = v_tenant and created_at >= v_from and created_at < v_to
                  group by 1) d), '[]'::json),
    'batches', coalesce((select json_agg(row_to_json(b) order by b."expiresAt") from (
                   select id, kind, points, remaining, expires_at as "expiresAt", created_at as "createdAt"
                     from credit_batches where tenant_id = v_tenant) b), '[]'::json),
    'balance', coalesce((select sum(remaining) from credit_batches
                          where tenant_id = v_tenant and (expires_at is null or expires_at > now())), 0)
  );
end $$;
revoke all on function usage_statement(timestamptz, timestamptz) from public;
grant execute on function usage_statement(timestamptz, timestamptz) to wakeel_app;

-- قائمة المستأجرين للمشغّل: ملخص تشغيلي بلا محتوى تجاري (لا منتجات ولا أوردرات
-- ولا محادثات) — أسماء النشاط والأرصدة وحالات الطوابير فقط.
create or replace function platform_list_tenants() returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_platform' then raise exception 'platform_list_tenants: role not authorized' using errcode = '42501'; end if;
  return coalesce((select json_agg(row_to_json(t) order by t."createdAt" desc) from (
    select t.id, t.business_name as "businessName", t.created_at as "createdAt",
           (select count(*)::int from memberships m where m.tenant_id = t.id) as "memberCount",
           coalesce((select sum(remaining) from credit_batches b
                      where b.tenant_id = t.id and (b.expires_at is null or b.expires_at > now())), 0) as "balance",
           (select count(*)::int from topups p where p.tenant_id = t.id and p.status = 'pending_review') as "pendingTopups",
           (select count(*)::int from booking_reconciliation r where r.tenant_id = t.id and r.status = 'open') as "openBookingHolds",
           (select count(*)::int from outbound_receipt_evidence e where e.tenant_id = t.id and e.verdict = 'held') as "heldReceiptEvidence"
      from tenants t) t), '[]'::json);
end $$;
revoke all on function platform_list_tenants() from public;
grant execute on function platform_list_tenants() to wakeel_platform;

-- تفصيل مستأجر واحد للمشغّل: الدفاتر المالية والطوابير فقط — بلا محتوى تجاري.
create or replace function platform_tenant_detail(p_tenant text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if session_user <> 'wakeel_platform' then raise exception 'platform_tenant_detail: role not authorized' using errcode = '42501'; end if;
  if not exists (select 1 from tenants where id = p_tenant) then
    return json_build_object('error', 'مستأجر غير موجود');
  end if;
  return json_build_object(
    'tenant', (select json_build_object('id', t.id, 'businessName', t.business_name, 'createdAt', t.created_at)
                 from tenants t where t.id = p_tenant),
    'balance', coalesce((select sum(remaining) from credit_batches
                          where tenant_id = p_tenant and (expires_at is null or expires_at > now())), 0),
    'batches', coalesce((select json_agg(row_to_json(b) order by b."createdAt" desc) from (
                   select id, kind, points, remaining, expires_at as "expiresAt", created_at as "createdAt"
                     from credit_batches where tenant_id = p_tenant) b), '[]'::json),
    'recentLedger', coalesce((select json_agg(row_to_json(l) order by l."createdAt" desc) from (
                        select action_key as "actionKey", points, created_at as "createdAt"
                          from ledger_entries where tenant_id = p_tenant
                          order by created_at desc limit 50) l), '[]'::json),
    'topups', coalesce((select json_agg(row_to_json(p) order by p."createdAt" desc) from (
                  select id, points, status, note, decided_at as "decidedAt", created_at as "createdAt"
                    from topups where tenant_id = p_tenant) p), '[]'::json),
    'openBookingHolds', (select count(*)::int from booking_reconciliation where tenant_id = p_tenant and status = 'open'),
    'heldReceiptEvidence', (select count(*)::int from outbound_receipt_evidence where tenant_id = p_tenant and verdict = 'held')
  );
end $$;
revoke all on function platform_tenant_detail(text) from public;
grant execute on function platform_tenant_detail(text) to wakeel_platform;
