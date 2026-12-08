-- 108 (مراجعة 152): قرارات على عروض الحجز — الرفض/الإلغاء الصريح قرار مسجل
-- يسقط العرض المعلق. الجدول يبقى إلحاقيًا: kind='presentation' عرض، 'declined' رفض.
alter table booking_presentations
  add column kind text not null default 'presentation' check (kind in ('presentation','declined'));
