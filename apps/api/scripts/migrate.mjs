// ترحيل المخطط خطوة منفصلة عن التقديم: يتصل ببيانات اعتماد مالك (DATABASE_URL)
// أو بالقاعدة المضمّنة المحلية، يطبق الترحيلات، ثم يخرج — الخادم لا يرى هذه الصلاحية.
import { bootDb } from '../src/db.mjs';

const pools = await bootDb({ owner: true });
console.log('الترحيلات مطبقة — أغلق اتصال المالك. شغّل الخادم الآن.');
await pools.stop();
