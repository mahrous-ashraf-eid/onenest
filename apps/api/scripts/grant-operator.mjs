// توفير حساب مشغّل منصة — القناة المستقلة الوحيدة لمنح الصلاحية.
// يتطلب وصولًا مباشرًا لقاعدة البيانات (دور الترحيلات)، لا يمر بالتسجيل العام.
// الاستخدام: PLATFORM_ADMINS=op@wakeel.app node scripts/grant-operator.mjs op@wakeel.app [اسم]
import { randomBytes } from 'node:crypto';
import { bootDb } from '../src/db.mjs';

const email = (process.argv[2] || '').trim().toLowerCase();
const name = process.argv[3] || 'مشغّل المنصة';
if (!email) { console.error('Usage: node scripts/grant-operator.mjs <email> [name]'); process.exit(1); }
if (!PLATFORM_ALLOW(email)) { console.error(`الإيميل ${email} ليس في قائمة PLATFORM_ADMINS المضبوطة بالبيئة — أضِفه هناك أولًا`); process.exit(1); }

function PLATFORM_ALLOW(e) {
  return (process.env.PLATFORM_ADMINS || '').split(',').map((s) => s.trim().toLowerCase()).includes(e);
}

const pools = await bootDb({ owner: true });
const existing = await pools.adminPool.query('select id, is_platform_admin from users where email = $1', [email]);
if (existing.rows[0]) {
  // لا نرث هوية مسجلة علنًا: كلمة سر جديدة + إلغاء كل الجلسات القائمة قبل المنح
  const password = randomBytes(9).toString('base64url') + '1!';
  await pools.adminPool.query("update users set is_platform_admin = true, password_hash = crypt($2, gen_salt('bf')), must_change_password = true where id = $1", [existing.rows[0].id, password]);
  await pools.adminPool.query('delete from sessions where user_id = $1', [existing.rows[0].id]);
  console.log(`تمت ترقية الحساب الموجود لمشغّل مع إعادة تعيين كلمة السر وإلغاء كل الجلسات: ${email}`);
  console.log(`كلمة السر الجديدة (تُعرض مرة واحدة هنا فقط): ${password}`);
} else {
  const password = randomBytes(9).toString('base64url') + '1!';
  await pools.adminPool.query(
    "insert into users (id, email, name, password_hash, is_platform_admin, must_change_password) values ($1,$2,$3,crypt($4, gen_salt('bf')),true,true)",
    ['usr_' + randomBytes(9).toString('hex'), email, name, password]);
  console.log(`أُنشئ حساب مشغّل جديد: ${email}`);
  console.log(`كلمة السر المؤقتة (تُعرض مرة واحدة هنا فقط): ${password}`);
  console.log('سيُطلب تغييرها إجباريًا عند أول دخول — كل المسارات الأخرى محجوبة حتى يتم ذلك.');
}
await pools.stop();
process.exit(0);
