-- 106: فصل المدخل — قنوات local-simulation لا تقبل نشرًا خارجيًا بمفتاح إطلاقًا.
--
-- مراجعة 150: قبول قناة المحاكاة منشورات خارجية موقَّعة بالسر يهزّ نطاق
-- «تركيبة فقط»: متسوق حقيقي يستطيع دخول حارة المحاكاة ونيل دلالات موافقة
-- تركيبية. الإغلاق في الجذر: دالة سكّ سياق القناة بالسر ترفض الأنواع التركيبية،
-- فلا يملك السر التركيبي أي مسار خارجي صالح (ولا يُسلَّم أصلًا — createChannel
-- لا يعيده لقنوات المحاكاة). مدخل التركيبة الوحيد: جلسة التاجر عبر
-- simulate-inbound الموسومة، وما بعد الباب مسار الوبهوك حرفيًا.
create or replace function issue_channel_context(p_channel_id text, p_key text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_channel_context: role not authorized'; end if;
  perform set_config('app.is_platform', 'on', true);
  -- 106: kind <> 'local-simulation' — لا باب خارجي للتراكيب حتى بمعرفة السر
  select tenant_id into t from tenant_channels
  where id = p_channel_id and status = 'active' and kind <> 'local-simulation'
    and secret_hash = encode(digest(p_key, 'sha256'), 'hex');
  if not found then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  -- المعرف لا يحوي «:» (بادئة_hex) والتوقيع hex خالص — الدمج آمن
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_channel_context(text, text) from public;
grant execute on function issue_channel_context(text, text) to wakeel_auth;
