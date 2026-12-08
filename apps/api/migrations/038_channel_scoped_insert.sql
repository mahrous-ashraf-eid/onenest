-- 038: قصر حقن سياق القناة على قناتها فقط (مراجعة الجولة الثالثة عشرة).
-- سياسات 037 كانت تتحقق من صحة سياق القناة والمستأجر لكنها لا تربط الصف
-- بالقناة نفسها: سياق قناة مُسرب كان يقدر يفتح محادثة منسوبة لقناة أخرى
-- (channel_id مغاير) فيلوث سقوفها وإحصاءها، ويحقن رسائل في محادثات قنوات أخرى.
-- الآن: المحادثة المحقونة بسياق قناة يجب أن تحمل channel_id القناة نفسها،
-- والرسالة المحقونة يجب أن تتبع محادثة هذه القناة تحديدًا.
-- ملحوظة ترقية: محادثات webhook المسجلة قبل 037 (عمود channel_id كان غير
-- موجود فتبقى قيمته NULL) تصبح للقراءة فقط أمام مفاتيح القنوات — لا بيانات
-- إنتاج قائمة بعد، والرسائل الجديدة تفتح محادثات منسوبة صحيحًا.
drop policy if exists channel_inbox_insert on conversations;
create policy channel_inbox_insert on conversations for insert with check (
  tenant_id = current_setting('app.tenant_id', true)
  and tenant_channel_ctx_valid()
  and channel_id = current_setting('app.channel_id', true)
);
drop policy if exists channel_inbox_insert on inbox_messages;
create policy channel_inbox_insert on inbox_messages for insert with check (
  tenant_id = current_setting('app.tenant_id', true)
  and tenant_channel_ctx_valid()
  and exists (
    select 1 from conversations cv
    where cv.id = inbox_messages.conversation_id
      and cv.tenant_id = current_setting('app.tenant_id', true)
      and cv.channel_id = current_setting('app.channel_id', true)
  )
);
