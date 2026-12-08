// نقطة تشغيل الخادم. لا يحتفظ التشغيل ببيانات اعتماد مالك ولا يرحّل عند كل إقلاع:
// الترحيل خطوة منفصلة (scripts/migrate.mjs). في التطوير المضمّن نهيئ مرة واحدة
// بصلاحية مالك محلية ثم نغلقها ونقلع بمجمعي التشغيل فقط.
import { bootDb } from './db.mjs';
import { Repo } from './repo.mjs';
import { createApp } from './server.mjs';
import { databaseReadiness } from './health.mjs';
import { installShutdownSignals } from './http-lifecycle.mjs';
import { PORT } from './config.mjs';
import {bindHost} from './deployment-config.mjs';
import { realRunRefusal } from './demo-data.mjs';
const host=bindHost();

if (!process.env.DATABASE_URL) {
  // تطوير محلي: تهيئة المخطط عبر مالك محلي مؤقت ثم إغلاقه قبل التقديم
  const setup = await bootDb({ owner: true });
  await setup.stop();
}
const pools = await bootDb();

// التشغيل الحقيقي بيرفض يقوم على قاعدة فيها بيانات عرض (حسابات .local اللي بيتعمل منها حساب المالك التجريبي).
// فشل التحقق نفسه = رفض (fail closed)، لأن قاعدة مش قادر أتأكد منها مش قاعدة حقيقية مضمونة.
if (process.env.NODE_ENV === 'production') {
  try {
    const refusal = await realRunRefusal(pools);
    if (refusal) { for (const line of refusal) console.error(line); await pools.stop(); process.exit(1); }
  } catch (e) {
    console.error('مرفوض التشغيل في الوضع الحقيقي: مش قادر أتأكد من بيانات العرض (' + e.message + ').');
    await pools.stop(); process.exit(1);
  }
}
const readiness=databaseReadiness([pools.appPool,pools.authPool,pools.platformPool]);
const app = createApp(new Repo(pools),{readiness});
app.listen(PORT, host, () => console.log(`wakeel api + web on http://localhost:${PORT}`));

installShutdownSignals(app,()=>pools.stop());
