-- 101 (مراجعة 136): الحجر بدل الحذف للحالة المختلطة Meta/متجر.
-- قاعدة 100 (الأقدم يفوز والأحدث يُحذف) كانت تختار تفويضًا بلا أساس وتتلف
-- سجلًا: عمر الإعداد لا يثبت نيّة المالك. القاعدة البديلة:
--  1) أي قناة تحمل الإعدادين تُعلَّم status='conflicted': كل مسارات الدخول
--     الموقعة (Meta/متجر/مفتاح قناة) تشترط status='active' فتُغلق تلقائيًا —
--     لا حذف ولا اختيار، والسجلان محفوظان كما هما.
--  2) الحالة ظاهرة للمالك عبر قائمة القنوات (status يُعاد كما هو).
--  3) الحل قرار مالك صريح فقط: resolve_channel_config_conflict يختار أي إعداد
--     يبقى؛ حينها يُحذف إعداد الطرف الآخر بقرار موثق ويُعاد تنشيط القناة بـ kind
--     الفائز. لا مسار آخر يخرج القناة من conflicted.

alter table tenant_channels drop constraint if exists tenant_channels_status_check;
alter table tenant_channels add constraint tenant_channels_status_check
  check (status in ('active', 'revoked', 'conflicted'));

create or replace function reconcile_mixed_channel_configs() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fixed int;
begin
  -- حجر بلا مساس بالإعدادين: فشل مغلق عبر شرط status='active' في كل مسارات الدخول
  update tenant_channels ch set status = 'conflicted'
   where ch.status = 'active'
     and exists (select 1 from channel_meta_config mc where mc.channel_id = ch.id)
     and exists (select 1 from store_connection_config sc where sc.channel_id = ch.id);
  get diagnostics v_fixed = row_count;
  return v_fixed;
end $$;
revoke all on function reconcile_mixed_channel_configs() from public;
grant execute on function reconcile_mixed_channel_configs() to wakeel_app;

select reconcile_mixed_channel_configs();

-- حل صريح بجلسة مالك موقعة: يختار الإعداد الباقي؛ المحذوف هنا محذوف بقرار موثق،
-- لا بقاعدة آلية. القناة تخرج نشطة بـ kind الفائز.
create or replace function resolve_channel_config_conflict(p_channel_id text, p_keep text) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_tenant text := current_setting('app.tenant_id', true);
begin
  if not tenant_ctx_valid() then
    raise exception 'resolve_channel_config_conflict: signed live session context required' using errcode = '42501';
  end if;
  if not exists (select 1 from memberships
                  where tenant_id = v_tenant and user_id = current_setting('app.user_id', true) and role = 'owner') then
    raise exception 'resolve_channel_config_conflict: owner session required' using errcode = '42501';
  end if;
  if p_keep not in ('meta', 'store') then
    return json_build_object('error', 'الاختيار meta أو store فقط');
  end if;
  perform 1 from tenant_channels where id = p_channel_id for update;
  if not exists (select 1 from tenant_channels
                  where id = p_channel_id and tenant_id = v_tenant and status = 'conflicted') then
    return json_build_object('error', 'لا حالة مختلطة على هذه القناة');
  end if;
  if not exists (select 1 from channel_meta_config where channel_id = p_channel_id)
     or not exists (select 1 from store_connection_config where channel_id = p_channel_id) then
    return json_build_object('error', 'أحد الإعدادين غير موجود — لا شيء ليُحل');
  end if;
  if p_keep = 'meta' then
    delete from store_connection_config where channel_id = p_channel_id;
    update tenant_channels set kind = 'webhook-inbound', status = 'active' where id = p_channel_id;
  else
    delete from channel_meta_config where channel_id = p_channel_id;
    update tenant_channels set kind = 'store-webhook', status = 'active' where id = p_channel_id;
  end if;
  return json_build_object('ok', true, 'kept', p_keep);
end $$;
revoke all on function resolve_channel_config_conflict(text, text) from public;
grant execute on function resolve_channel_config_conflict(text, text) to wakeel_app;
