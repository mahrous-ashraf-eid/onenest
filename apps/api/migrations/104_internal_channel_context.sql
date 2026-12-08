-- 104: إصدار سياق قناة داخلي — لمحوّل المحاكاة المحلي (sales-assist) فقط.
--
-- لماذا: المحوّل المحاكى جزء من المنصة نفسها ولا يملك سر القناة (يُحفظ هاشه فقط،
-- 036). هذه الدالة تسكّ نفس صيغة السياق التي يسكّها issue_channel_context حرفًا،
-- فيمر كل ما بعدها بالبوابات نفسها بلا استثناء: سياسات RLS للقناة،
-- channel_order_create/confirm (إعادة التسعير اللحظية، المخزون، العنوان، بصمة
-- الشروط، ربط المُرسِل، السقوف). لا مسار موازٍ ولا التفاف على أي بوابة.
--
-- ما لا تفعله: لا تفعّل قناة حقيقية ولا تصحح اعتماد مزوّد خارجي — القنوات
-- الحقيقية (ميتا وغيرها) تبقى موقوفة خلف بوابات الاعتماد والتوقيع الخاصة بها،
-- ومحوّلات المزوّدين الخارجيين MUST تصادق عبر issue_channel_context بالسر كما
-- كانت. التنفيذ مقصور على دور المصادقة (wakeel_auth) ومربوط بمستأجر محدد،
-- والقناة الموقوفة تُرفض لحظيًا مثل المفتاح المسروق تمامًا.
create or replace function issue_channel_context_internal(p_channel_id text, p_tenant_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text;
  s text;
begin
  if session_user <> 'wakeel_auth' then raise exception 'issue_channel_context_internal: role not authorized'; end if;
  perform set_config('app.is_platform', 'on', true);
  select tenant_id into t from tenant_channels
   where id = p_channel_id and status = 'active';
  if not found then return null; end if;
  if t is distinct from p_tenant_id then return null; end if;
  select value into s from db_secrets where key = 'tenant_ctx';
  return t || ':' || encode(hmac('channel:' || p_channel_id || ':' || t, s, 'sha256'), 'hex');
end;
$$;
revoke all on function issue_channel_context_internal(text, text) from public;
grant execute on function issue_channel_context_internal(text, text) to wakeel_auth;
