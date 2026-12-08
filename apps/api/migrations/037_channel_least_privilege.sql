-- 037: تضييق صلاحية سياق القناة إلى الحقن فقط + تتبع القناة على المحادثة.
-- مراجعة الجولة الثانية عشرة: سياسات 036 كانت FOR ALL — سياق قناة مُسرب كان
-- يقدر يحذف سجل محادثات ورسائل المستأجر، وهو يتجاوز حقوق الحقن اللازمة.
-- الآن: قراءة وإدراج فقط على conversations وinbox_messages، بلا update ولا
-- delete (الاقتراح يُكتب في نفس إدراج الرسالة منذ هذه الجولة). وقناة واحدة لا
-- تقدر تعدّل ولا تمحو ما حقنته بعد تسجيله.
drop policy if exists channel_inbox on conversations;
create policy channel_inbox_select on conversations for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_inbox_insert on conversations for insert with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
drop policy if exists channel_inbox on inbox_messages;
create policy channel_inbox_select on inbox_messages for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_inbox_insert on inbox_messages for insert with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
drop policy if exists channel_fires on automation_fires;
create policy channel_fires_select on automation_fires for select using (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);
create policy channel_fires_insert on automation_fires for insert with check (
  tenant_id = current_setting('app.tenant_id', true) and tenant_channel_ctx_valid()
);

-- نسب المحادثة لقناة الويبهوك التي فتحتها (سقف إنشاء المحادثات لكل قناة + تشخيص)
alter table conversations add column if not exists channel_id text;
create index if not exists conversations_channel_created
  on conversations (channel_id, created_at) where channel_id is not null;
