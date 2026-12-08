-- 057: تضييق نطاق مفتاح الموجّه المنصّي — مراجعة 33:
-- منح 055 SELECT واسعًا على app_settings لدور التطبيق يعرّض كل مفتاح حاضر ومستقبل
-- (قد يُضاف سرّ يومًا). يُسحب المنح الواسع ويُستبدل بدالة definer تقرأ مفتاح
-- الموجّه وحده. دور المنصة يبقى مالكًا لتحرير إعداداته (سلطة مالك المنصة ذاتها).
revoke select on app_settings from wakeel_app;

create or replace function platform_nabih_prompt() returns text
language plpgsql stable security definer set search_path = public, pg_temp set row_security = off as $$
begin
  -- مفتاح واحد مسموح — لا وصول عام للإعدادات من دور التطبيق
  return (select value from app_settings where key = 'nabih_sales_prompt');
end;
$$;
revoke all on function platform_nabih_prompt() from public;
grant execute on function platform_nabih_prompt() to wakeel_app;
grant execute on function platform_nabih_prompt() to wakeel_platform;
