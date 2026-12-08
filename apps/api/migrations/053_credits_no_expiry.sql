-- 053 (توفيق النموذج الكامل): رصيد الاستخدام بلا تاريخ انتهاء — تفضيل المالك المصرّح.
-- قبل هذا الترحيل كانت الدفعات تُسك بانتهاء (تجربة 90 يومًا، شحن واسترداد 30 يومًا)
-- ويُسقط المنتهي من الرصيد المتاح. الآن expires_at اختياري وNULL = بلا انتهاء،
-- وكل سك جديد بلا انتهاء، والدفعات القائمة تُحال إلى NULL. دفتر المحاسبة لا يُمس:
-- لا حذف ولا تعديل لنقاط أو أرصدة أو قيود — إزالة شرط الزمن فقط. الحقل يبقى
-- للتوافق ولأي سياسة مستقبلية صريحة، والقراءات تتسامح مع قيمة قديمة غير NULL.
-- أثر مقصود وموثّق: update أدناه يحيل كل الدفعات القائمة إلى بلا انتهاء، فيُحيي
-- دفعة منتهية ما زال فيها باقٍ (remaining > 0) فتُحسب في الرصيد من جديد؛
-- المستهلَك بالكامل (remaining = 0) يبقى صفرًا — لا نقاط تُستحدث. القرار نابع من
-- سياسة «بلا انتهاء» ذاتها: انتهاء الزمن لم يعد سببًا لإسقاط رصيد ممنوح.

alter table credit_batches alter column expires_at drop not null;
update credit_batches set expires_at = null;

-- سك الشحن المعتمد: بلا انتهاء (إعادة تعريف نسخة 026 بتغيير قيمة الانتهاء فقط)
create or replace function decide_topup(p_topup_id text, p_decision text, p_decided_by text, p_batch_id text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t topups%rowtype;
begin
  if session_user <> 'wakeel_platform' then raise exception 'decide_topup: role not authorized'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception 'decide_topup: unknown decision'; end if;
  select * into t from topups where id = p_topup_id for update;
  if not found or t.status <> 'pending_review' then return false; end if;
  update topups set status = p_decision, decided_by = p_decided_by, decided_at = now() where id = p_topup_id;
  if p_decision = 'approved' then
    insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
     values (p_batch_id, t.tenant_id, t.points, t.points, 'topup', null, 'topup:' || p_topup_id);
  end if;
  return true;
end;
$$;

-- سك الاسترداد: بلا انتهاء (إعادة تعريف نسخة 027 بتغيير قيمة الانتهاء فقط)
create or replace function refund_operation(p_tenant_id text, p_key text, p_batch_id text, p_ledger_key text, p_resolved_by text)
returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o record;
begin
  if session_user not in ('wakeel_app', 'wakeel_platform') then raise exception 'refund_operation: role not authorized'; end if;
  if session_user = 'wakeel_app'
     and not (current_setting('app.tenant_id', true) = p_tenant_id and tenant_ctx_valid()) then
    raise exception 'refund_operation: tenant context not signed';
  end if;
  select kind, charged_points, status into o from operations
   where tenant_id = p_tenant_id and idempotency_key = p_key for update;
  if not found then return null; end if;
  if o.status not in ('charged', 'failed_suspended') then return null; end if;
  insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
   values (p_batch_id, p_tenant_id, o.charged_points, o.charged_points, 'refund', null, 'refund:' || p_key);
  insert into ledger_entries (tenant_id, batch_id, action_key, points, idempotency_key)
   values (p_tenant_id, p_batch_id, 'refund:' || o.kind, -o.charged_points, p_ledger_key);
  update operations set status = 'failed_refunded', resolved_by = p_resolved_by, completed_at = now()
   where tenant_id = p_tenant_id and idempotency_key = p_key;
  return o.charged_points;
end;
$$;

-- سك منحة التجربة: بلا انتهاء (إعادة تعريف نسخة 027؛ ثابت الأيام لم يعد مستخدمًا)
create or replace function complete_signup(
  p_user_id text, p_tenant_id text, p_business_name text,
  p_sections text[], p_batch_id text, p_token_hash text
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_trial_points constant numeric := 20;
  c_review_queue_cap constant int := 500;
  v_trial_rate_cap int;
begin
  if session_user <> 'wakeel_auth' then raise exception 'complete_signup: role not authorized'; end if;
  if not exists (select 1 from users where id = p_user_id and created_at > now() - interval '10 minutes') then
    raise exception 'complete_signup: user must be freshly created within the signup transaction';
  end if;
  if exists (select 1 from memberships where user_id = p_user_id) then
    raise exception 'complete_signup: trial grant already used (user has an existing membership)';
  end if;
  if exists (select 1 from credit_batches where tenant_id = p_tenant_id and kind = 'trial') then
    raise exception 'complete_signup: trial batch already exists for tenant';
  end if;
  v_trial_rate_cap := coalesce((select value::int from app_settings where key = 'trial_rate_cap'), 60);
  perform set_config('app.is_platform', 'on', true);
  insert into tenants (id, business_name) values (p_tenant_id, p_business_name);
  insert into memberships (tenant_id, user_id, role, sections) values (p_tenant_id, p_user_id, 'owner', p_sections);
  if (select count(*) from credit_batches where kind = 'trial' and created_at > now() - interval '1 hour') >= v_trial_rate_cap then
    if (select count(*) from topups where status = 'pending_review') < c_review_queue_cap then
      insert into topups (id, tenant_id, points, note, status)
        values (p_batch_id, p_tenant_id, c_trial_points, 'منحة trial محالة لكاسر تيار الإساءة — مراجعة يدوية', 'pending_review');
    end if;
  else
    insert into credit_batches (id, tenant_id, points, remaining, kind, expires_at, source)
      values (p_batch_id, p_tenant_id, c_trial_points, c_trial_points, 'trial', null, 'trial:' || p_user_id);
  end if;
  insert into sessions (token, user_id, expires_at) values (p_token_hash, p_user_id, now() + interval '7 days');
end;
$$;
