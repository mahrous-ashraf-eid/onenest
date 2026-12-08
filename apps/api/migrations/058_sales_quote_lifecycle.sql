-- 058: دورة حياة مسودات العروض + عدم تكرار — مراجعة 34:
-- تكرار POST على نفس الرسالة يعيد المسودة نفسها بلا صف جديد؛ رسالة واردة أحدث
-- تجعل المسودات المفتوحة السابقة superseded. قيدان يضمنان ذلك تحت التزامن:
-- فريد (conversation,message) يمنع ازدواج نفس الرسالة، وفريد جزئي واحد-مفتوح
-- لكل محادثة يمنع مسودتين مفتوحتين معًا.
-- لا حالة «قابلة للترقية»: المسودة لا تفوّض طلبًا أبدًا — الطلب الفعلي يمر حصرًا
-- بمسار القناة (039..) وبوابات الموافقة/الهوية/العنوان/السعر/المخزون/الدفع (041..052).
alter table sales_quotes add column if not exists status text not null default 'open';
alter table sales_quotes drop constraint if exists sales_quotes_status_check;
alter table sales_quotes add constraint sales_quotes_status_check check (status in ('open','superseded','cancelled'));

-- لقطات أقدم لنفس الرسالة أُزيحت أثناء التسوية تُحفظ هنا صراحة (مراجعة 35c).
alter table sales_quotes add column if not exists prior_snapshots jsonb not null default '[]';

-- تسوية حتمية لبيانات ما قبل 058 قبل فرض القيود (مراجعة 35: قاعدة 037..057 قد تحمل
-- تكرارات لأن الإنشاء المكرر كان يضيف صفًا جديدًا). لا تنظيف يدوي — الترحيل نفسه يسوّي:
--  أ) تكرارات نفس (المحادثة،الرسالة) — سياسة احتفاظ مدروسة (مراجعة 35c): التكرارات
--     ليست بالضرورة متطابقة؛ كل مسودة لقطة كتالوج وقت إنشائها وقد يتغير السعر بين
--     مسودتين على الرسالة نفسها (350 ثم 400). نبقي الأحدث مسودةً حية — لا يجوز أن
--     تظهر لقطة قديمة كمسودة حالية — ونؤرشف الحقول المعنوية للأقدم في prior_snapshots
--     على الصف الباقي مرتبة زمنيًا، ثم نحذفها؛ الحذف إلزامي لأن القيد الفريد يشمل
--     كل الحالات، لكن لا معنى يُفقد بصمت ولا يُدَّعى أن المحذوف كان طبق الأصل.
with ranked as (
  select id, conversation_id, message_id,
         row_number() over (partition by conversation_id, message_id order by created_at desc, id desc) as rn
  from sales_quotes
),
arch as (
  select rk.id as keep_id,
         jsonb_agg(jsonb_build_object(
           'id', s.id, 'product_id', s.product_id, 'qty', s.qty,
           'unit_price', s.unit_price, 'shipping', s.shipping, 'total', s.total,
           'missing_fields', s.missing_fields, 'source', s.source, 'created_at', s.created_at
         ) order by s.created_at, s.id) as snaps
  from sales_quotes s
  join ranked rs on rs.id = s.id and rs.rn > 1
  join ranked rk on rk.conversation_id = s.conversation_id and rk.message_id = s.message_id and rk.rn = 1
  group by rk.id
)
update sales_quotes k
set prior_snapshots = k.prior_snapshots || arch.snaps
from arch
where k.id = arch.keep_id;

delete from sales_quotes s
using (
  select id, row_number() over (partition by conversation_id, message_id order by created_at desc, id desc) as rn
  from sales_quotes
) r
where s.id = r.id and r.rn > 1;

--  ب) أكثر من مسودة مفتوحة عبر رسائل المحادثة الواحدة: سجل معنوي يُحفظ — تبقى المسودة
--     المربوطة بأحدث رسالة واردة مفتوحة، والأقدم تصبح superseded لا تُحذف. الترتيب حتمي:
--     created_at للرسالة ثم idها كسرًا للتعادل.
update sales_quotes q
set status = 'superseded'
from inbox_messages qm
where qm.id = q.message_id
  and q.status = 'open'
  and exists (
    select 1
    from sales_quotes n
    join inbox_messages nm on nm.id = n.message_id
    where n.conversation_id = q.conversation_id
      and n.id <> q.id
      and (nm.created_at, nm.id) > (qm.created_at, qm.id)
  );

create unique index if not exists sales_quotes_conv_message_uq on sales_quotes (conversation_id, message_id);
create unique index if not exists sales_quotes_one_open on sales_quotes (conversation_id) where status = 'open';

grant update (status) on sales_quotes to wakeel_app;
