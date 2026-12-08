-- 055: طبقات موجّه «نبيه» — فصل السلطات الثلاث:
--   أ) حدود سلامة ثابتة في الكود (NABIH_SAFETY_BOUNDARY) لا تُخزَّن ولا تُحرَّر عبر أي واجهة.
--   ب) الافتراضي المنصّي: مفتاح app_settings('nabih_sales_prompt') يحرّره مالك المنصة فقط
--      (دور wakeel_platform)؛ غيابه يرجع لثابت الكود. قراءة المفتاح متاحة لدور التطبيق
--      لأن التركيب يحدث داخل سياق المستأجر عند توليد الرد.
--   ج) تخصيص التاجر: merchant_instruction محدود الطول — نبرة وتعليمات متجر تُلحق تحت
--      طبقتي الثابت والمنصة، ولا تملك استبدالهما (إعادة تسمية عمود 054 وتوضيح الدلالة).
alter table tenant_prompts rename column sales_system_prompt to merchant_instruction;
alter table tenant_prompts drop constraint if exists tenant_prompts_sales_system_prompt_check;
alter table tenant_prompts drop constraint if exists tenant_prompts_merchant_instruction_check;
alter table tenant_prompts add constraint tenant_prompts_merchant_instruction_check
  check (char_length(merchant_instruction) between 3 and 2000);

grant select on app_settings to wakeel_app;
grant select, insert, update (value) on app_settings to wakeel_platform;
