-- دور مصادقة أضيق للتشغيل العادي: يقرأ جداول الهوية، ينشئ مستخدمين بلا عمود الصلاحية،
-- ويدير الجلسات. لا يقرأ/يكتب بيانات المتاجر. دور التطبيق يفقد الكتابة على users/sessions.
do $$
begin
  if not exists (select from pg_roles where rolname = 'wakeel_auth') then
    create role wakeel_auth login nosuperuser nocreatedb nocreaterole;
  end if;
end $$;
grant usage on schema public to wakeel_auth;
grant select on users, memberships, tenants to wakeel_auth;
-- الإنشاء بأعمدة صريحة بلا is_platform_admin: التسجيل العام لا يستطيع زرع صلاحية مشغّل
grant insert (id, email, name, password_hash) on users to wakeel_auth;
grant insert on tenants, memberships, credit_batches to wakeel_auth;
grant select, insert, update, delete on sessions to wakeel_auth;
grant execute on function is_tenant_member(text, text) to wakeel_auth;
grant execute on function is_tenant_owner(text, text) to wakeel_auth;
-- دور التطبيق لا يكتب الهوية ولا الجلسات: حقول الصلاحية بعيدة عن مسار التشغيل
revoke insert, update, delete on users from wakeel_app;
revoke all on sessions from wakeel_app;
