// بيانات العرض في OneNest: الحسابات اللي على دومين .local (اللي بيتعمل واحد منها بـ`npm run owner:demo`
// بإيميل زي owner@onenest.local) والمستأجرين اللي الحسابات دي مالكتها.
// الغرض: التشغيل الحقيقي (NODE_ENV=production) يرفض يقوم على قاعدة فيها بيانات عرض،
// وكمان مسار جهوزية لمالك المنصة يقول له إن فيه داتا عرض لسه.
export const DEMO_EMAIL_DOMAIN = '@onenest.local';

export async function demoData(pools) {
  const one = async (sql, params = []) => Number((await pools.platformPool.query(sql, params)).rows[0].c);
  const users = await one('select count(*) c from users where lower(email) like $1', ['%' + DEMO_EMAIL_DOMAIN]);
  const tenants = await one(
    "select count(*) c from tenants t join memberships m on m.tenant_id = t.id join users u on u.id = m.user_id where m.role = 'owner' and lower(u.email) like $1",
    ['%' + DEMO_EMAIL_DOMAIN]);
  return { users, tenants, total: users + tenants };
}

// رسالة الرفض بالعربي — دالة مستقلة عشان تتختبر من غير تشغيل السيرفر.
export function demoRefusalMessage({ users, tenants }) {
  return [
    `مرفوض التشغيل في الوضع الحقيقي: قاعدة البيانات فيها بيانات عرض (${users} حساب و${tenants} متجر على دومين ${DEMO_EMAIL_DOMAIN}).`,
    'امسح الحسابات دي والمتاجر بتاعتها أو ابدأ بقاعدة نضيفة، وبعدين شغّل تاني.',
  ];
}

// قرار الإقلاع: بيرجع رسالة الرفض لو فيه بيانات عرض، أو null لو القاعدة نضيفة.
export async function realRunRefusal(pools) {
  const d = await demoData(pools);
  return d.total > 0 ? demoRefusalMessage(d) : null;
}
