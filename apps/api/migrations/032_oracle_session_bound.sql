-- 032: سدّ ثغرة الأوراكل المتبقية من مراجعة الجولة السابعة.
-- نسخة 031 اشترطت فقط أن يساوي المعامل المُمرَّر GUC المستخدم — لكن GUC نفسه قابل
-- للضبط من المتصل، فكان بإمكان دور التطبيق ضبط app.user_id على معرف الضحية ثم
-- السؤال عن زوج (النشاط، الضحية) فيعود true. الآن الدالتان تشترطان أيضًا
-- session_user_valid(): المعرف المُمرَّر يجب أن يطابق مستخدم جلسة حية حقيقية
-- (app.session_hash + app.user_id معًا)، فلا إجابة عن أي هوية مزوّرة.
-- السياسات تمرر app.user_id ضمن جلسة حية أصلًا، فلا يتغير سلوكها الشرعي.
create or replace function is_tenant_member(t text, u text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp set row_security = off as $$
begin
  if u is distinct from current_setting('app.user_id', true) then return false; end if;
  if not session_user_valid() then return false; end if;
  return exists (select 1 from memberships where tenant_id = t and user_id = u);
end $$;

create or replace function is_tenant_owner(t text, u text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp set row_security = off as $$
begin
  if u is distinct from current_setting('app.user_id', true) then return false; end if;
  if not session_user_valid() then return false; end if;
  return exists (select 1 from memberships where tenant_id = t and user_id = u and role = 'owner');
end $$;
