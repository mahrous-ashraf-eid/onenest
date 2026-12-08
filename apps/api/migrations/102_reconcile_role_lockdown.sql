-- 102 (مراجعة 138): سحب صلاحية reconcile_mixed_channel_configs من دور التطبيق.
-- الدالة تسوّي حالات مختلطة عبر كل المستأجرين دفعة واحدة بلا بوابة جلسة/مستأجر:
-- الإغلاق الفاشل-مغلق يظل تعديلًا غير مفوّض عبر المستأجرين حين يملكه أي استدعاء
-- تطبيقي. هي أداة ترحيل فقط: تُنفَّذ بهوية الترحيل (المالك wakeel) داخل ملفات
-- الترحيل، ولا يملك دور wakeel_app ولا wakeel_platform استدعاءها إطلاقًا.
revoke execute on function reconcile_mixed_channel_configs() from wakeel_app;
revoke all on function reconcile_mixed_channel_configs() from public;
