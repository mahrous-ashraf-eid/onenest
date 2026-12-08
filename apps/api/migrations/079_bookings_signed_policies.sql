-- ترحيل أمامي للقواعد الموقّعة: قواعد 078 الأصلية (round96) كانت تقبل app.tenant_id غير موقّع.
-- لقواعد البيانات التي طبّقت 078 قبل التصحيح: نسقط الأسماء القديمة وننشئ الشكل الموقّع.
-- آمن ومتماثل على القواعد الجديدة أيضًا (drop if exists ثم create بنفس تعريف 078 المصحّح).

drop policy if exists tenants_upd_tz on tenants;
drop policy if exists tenants_upd_tz_signed on tenants;
create policy tenants_upd_tz_signed on tenants for update using (
  current_user in ('wakeel', 'wakeel_platform')
  or (id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists service_availability_all on service_availability;
drop policy if exists service_availability_signed on service_availability;
create policy service_availability_signed on service_availability for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists service_blackouts_all on service_blackouts;
drop policy if exists service_blackouts_signed on service_blackouts;
create policy service_blackouts_signed on service_blackouts for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);

drop policy if exists bookings_all on bookings;
drop policy if exists bookings_signed on bookings;
create policy bookings_signed on bookings for all using (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
) with check (
  current_user in ('wakeel', 'wakeel_platform')
  or (tenant_id = current_setting('app.tenant_id', true) and tenant_ctx_valid())
);
