import { fileURLToPath as __fu } from 'node:url';
// إقلاع قاعدة البيانات: embedded PostgreSQL محلي للتطوير، أو DATABASE_URL خارجي.
// يعيد { adminPool, appPool, stop } — admin للترحيلات، app (غير مميز) لحركة التشغيل حتى تنطبق RLS.
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import {validateProductionSecrets} from './deployment-config.mjs';
import { PG_PORT, PG_DATA_DIR } from './config.mjs';

let embedded = null; // مرجع لعملية postgres المضمّنة حتى لا يجمعه الـ GC

// ترحيلات مرقمة، تُطبق بالترتيب مرة واحدة لكل ملف، ولا تهدم البيانات.
// idempotent: تشغيلها مرة ثانية لا يفعل شيئًا.
// كل ملف يُطبق على اتصال واحد مؤجر داخل معاملة واحدة — الـ Pool كان يوزع معاملات
// الإقلاع على اتصالات مختلفة. قفل استشاري يمنع سباق الترحيل بين عمليتي إقلاع.
// إسناد كلمة مرور دور التشغيل بعد الترحيل، بمعامل (لا نص ثابت في أي ملف مرحلة).
// المصدر: APP_DB_PASSWORD إلزاميًا مع قاعدة خارجية؛ محليًا قيمة تطوير موثقة للمضمّن فقط.
export async function provisionAppRole(pool, appPassword, authPassword, platformPassword) {
  // ALTER ROLE لا يقبل معاملات مرتبطة — نهرب القيمة كقيمة نصية SQL حرفية
  if (appPassword) await pool.query("alter role wakeel_app with login password '" + appPassword.replace(/'/g, "''") + "'");
  if (authPassword) await pool.query("alter role wakeel_auth with login password '" + authPassword.replace(/'/g, "''") + "'");
  if (platformPassword) await pool.query("alter role wakeel_platform with login password '" + platformPassword.replace(/'/g, "''") + "'");
}

export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock(727272)');
    await client.query('create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())');
    const dir = __fu(new URL('../migrations/', import.meta.url));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const applied = new Set((await client.query('select name from _migrations')).rows.map((r) => r.name));
    const out = [];
    for (const f of files) {
      if (applied.has(f)) continue;
      const sql = await readFile(dir + f, 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into _migrations (name) values ($1)', [f]);
        await client.query('commit');
        out.push(f);
      } catch (e) {
        await client.query('rollback');
        throw new Error(`migration ${f} failed: ${e.message}`);
      }
    }
    return out; // أسماء الملفات المطبقة في هذه الجولة
  } finally {
    try { await client.query('select pg_advisory_unlock(727272)'); } catch {}
    client.release();
  }
}

// خيارات اتصال دور تشغيل فوق DATABASE_URL: يحافظ على المسار والاستعلامات (TLS وغيرها)
// ويبدّل الهوية فقط. node-postgres لا يفسر sslmode من السلسلة — نعينه صراحة.
function runtimeConfig(role, password) {
  const u = new URL(process.env.DATABASE_URL);
  const mode = u.searchParams.get('sslmode');
  u.username = encodeURIComponent(role);
  u.password = encodeURIComponent(password);
  const cfg = { connectionString: u.toString() };
  if (mode === 'require' || mode === 'prefer') cfg.ssl = { rejectUnauthorized: false };
  else if (mode === 'verify-ca' || mode === 'verify-full') cfg.ssl = { rejectUnauthorized: true };
  return cfg;
}

// عدد ملفات الترحيل المتوقع — للتحقق دون صلاحية مالك
async function expectedMigrationNames() {
  const dir = __fu(new URL('../migrations/', import.meta.url));
  return (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
}

// الإقلاع:
//  - التشغيل (افتراضي): مجمعا wakeel_app/wakeel_auth فقط. لا بيانات اعتماد مالك ولا ترحيل —
//    الترحيل خطوة منفصلة (scripts/migrate.mjs) ببيانات اعتماد مالك لا يحتفظ بها الخادم.
//  - owner:true (اختبارات/ترحيل محلي): يعيد adminPool أيضًا ويطبق الترحيلات.
export async function bootDb({ database = 'wakeel', fresh = false, owner = false } = {}) {
  validateProductionSecrets();
  const prod = !!process.env.DATABASE_URL;
  if (prod && fresh) throw new Error('fresh مدمر ومحظور مع DATABASE_URL خارجي — وضع التطوير المضمّن فقط');
  if (process.env.NODE_ENV === 'production' && !prod)
    throw new Error('الإنتاج يتطلب DATABASE_URL خارجية — القاعدة المضمّنة للتطوير فقط');

  let adminPool = null;
  if (owner) {
    if (prod) {
      adminPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    } else {
      const { default: EmbeddedPostgres } = await import('embedded-postgres');
      embedded = new EmbeddedPostgres({
        databaseDir: PG_DATA_DIR, user: 'wakeel', password: 'wakeel',
        port: PG_PORT, persistent: true, onLog: () => {}, onError: (e) => { try { console.error('[postgres]', e && e.message || e); } catch {} },
      });
      await embedded.initialise().catch(() => {});
      await embedded.start();
      adminPool = new pg.Pool({ host: '127.0.0.1', port: PG_PORT, user: 'wakeel', password: 'wakeel', database: 'postgres' });
      await adminPool.query(`create database ${database} encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'`).catch(() => {});
      await adminPool.end();
      adminPool = new pg.Pool({ host: '127.0.0.1', port: PG_PORT, user: 'wakeel', password: 'wakeel', database });
      if (fresh) {
        await adminPool.query('drop schema public cascade; create schema public; grant usage on schema public to wakeel_app;').catch(() =>
          adminPool.query('drop schema public cascade; create schema public;'));
      }
    }
    await migrate(adminPool);
    const appPassword = process.env.APP_DB_PASSWORD;
    const authPassword = process.env.APP_AUTH_PASSWORD;
    if (prod && !appPassword) throw new Error('APP_DB_PASSWORD مطلوب مع DATABASE_URL — لا بيانات اعتماد ثابتة في المصدر');
    if (prod && !authPassword) throw new Error('APP_AUTH_PASSWORD مطلوب مع DATABASE_URL — دور المصادقة ببيانات اعتماد بيئية');
    await provisionAppRole(adminPool, appPassword || 'wakeel_app_dev', authPassword || 'wakeel_auth_dev', process.env.APP_PLATFORM_PASSWORD || 'wakeel_platform_dev');
  } else if (!prod) {
    // تطوير مضمّن بلا مالك: نشغّل القاعدة فقط — الترحيل يكون قد تم عبر owner boot أو migrate.mjs
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    embedded = new EmbeddedPostgres({
      databaseDir: PG_DATA_DIR, user: 'wakeel', password: 'wakeel',
      port: PG_PORT, persistent: true, onLog: () => {}, onError: (e) => { try { console.error('[postgres]', e && e.message || e); } catch {} },
    });
    await embedded.initialise().catch(() => {});
    await embedded.start();
  }

  const appPassword = process.env.APP_DB_PASSWORD || (prod ? null : 'wakeel_app_dev');
  const authPassword = process.env.APP_AUTH_PASSWORD || (prod ? null : 'wakeel_auth_dev');
  const platformPassword = process.env.APP_PLATFORM_PASSWORD || (prod ? null : 'wakeel_platform_dev');
  if (prod && (!appPassword || !authPassword || !platformPassword))
    throw new Error('APP_DB_PASSWORD وAPP_AUTH_PASSWORD وAPP_PLATFORM_PASSWORD إلزامية مع DATABASE_URL');
  if (process.env.NODE_ENV === 'production' && (appPassword === 'wakeel_app_dev' || authPassword === 'wakeel_auth_dev' || platformPassword === 'wakeel_platform_dev'))
    throw new Error('بيانات اعتماد التطوير مرفوضة في الإنتاج');

  const STMT_MS = Number(process.env.DB_STATEMENT_TIMEOUT_MS || 30000);
  const appPool = prod
    ? new pg.Pool({statement_timeout:STMT_MS,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,...runtimeConfig('wakeel_app', appPassword)})
    : new pg.Pool({ statement_timeout: STMT_MS, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000, host: '127.0.0.1', port: PG_PORT, user: 'wakeel_app', password: appPassword, database });
  const authPool = prod
    ? new pg.Pool({statement_timeout:STMT_MS,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,...runtimeConfig('wakeel_auth', authPassword)})
    : new pg.Pool({ statement_timeout: STMT_MS, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000, host: '127.0.0.1', port: PG_PORT, user: 'wakeel_auth', password: authPassword, database });
  // قناة قرارات المنصة بدور مستقل: تسريب اعتماد التطبيق لا يمنح سلطة الاعتماد/التسوية/الضبط
  const platformPool = prod
    ? new pg.Pool({statement_timeout:STMT_MS,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,...runtimeConfig('wakeel_platform', platformPassword)})
    : new pg.Pool({ statement_timeout: STMT_MS, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000, host: '127.0.0.1', port: PG_PORT, user: 'wakeel_platform', password: platformPassword, database });
  // عميل خامل قد يُنهَى أثناء الإغلاق فيبعث خطأً على الـ pool — نبتلعه دفاعيًا
  if (adminPool) adminPool.on('error', () => {});
  appPool.on('error', () => {});
  authPool.on('error', () => {});
  platformPool.on('error', () => {});

  // التشغيل بلا مالك يتحقق أن الترحيلات مطبقة بالكامل — لا ترحيل ضمني وقت التقديم
  if (!owner) {
    try {
      const expected=await expectedMigrationNames();
      const applied=(await appPool.query('select name from _migrations')).rows.map(r=>r.name).sort();
      if(applied.length!==expected.length||applied.some((name,i)=>name!==expected[i]))
        throw new Error('migration-set-mismatch');
    }catch{
      await Promise.allSettled([platformPool.end(),authPool.end(),appPool.end()]);
      if(!prod&&embedded){await embedded.stop().catch(()=>{});embedded=null;}
      throw new Error('الترحيلات غير مطابقة للإصدار — نفّذ scripts/migrate.mjs وتحقق من الإصدار قبل التشغيل');
    }

  }

  const stop = async () => {
    await platformPool.end().catch(() => {});
    await authPool.end().catch(() => {});
    await appPool.end().catch(() => {});
    if (adminPool) await adminPool.end().catch(() => {});
    if (embedded) {
      await new Promise((r) => setTimeout(r, 150)); // مهلة لتسوية الإغلاق قبل إيقاف postgres
      await embedded.stop().catch(() => {});
      embedded = null;
    }
  };
  return { adminPool, appPool, authPool, platformPool, stop };
}

// ينفذ fn داخل معاملة واحدة على اتصال واحد مع سياق RLS.
// ctx: { userId?, tenantId?, isPlatform?, tenantSig? } — set local يموت مع نهاية المعاملة.
// tenantSig توقيع HMAC يصدره issue_tenant_context (دور المصادقة) بعد تحقق الجلسة والعضوية —
// سياسات RLS ودوال الرصيد لا تقبل app.tenant_id مجردًا منذ migration 027.
export class ProviderIngressContextError extends Error {
  constructor(){super('provider-context-not-current');this.code='42501';}
}
export async function withCtx(pool, ctx, fn) {
  const client = await pool.connect();
  try {
    if(ctx.repeatableRead&&ctx.readCommitted)throw new Error('conflicting transaction isolation');
    await client.query(ctx.repeatableRead ? 'begin isolation level repeatable read' : ctx.readCommitted ? 'begin isolation level read committed' : 'begin');
    await client.query('select set_config($1, $2, true), set_config($3, $4, true), set_config($5, $6, true), set_config($7, $8, true), set_config($9, $10, true), set_config($11, $12, true)',
      ['app.user_id', ctx.userId || '', 'app.tenant_id', ctx.tenantId || '', 'app.is_platform', ctx.isPlatform ? 'on' : 'off', 'app.tenant_sig', ctx.tenantSig || '', 'app.session_hash', ctx.sessionHash || '', 'app.channel_id', ctx.channelId || '']);
    // Provider HMAC contexts serialize local ingress with config rebind/revoke.
    // No provider network IO belongs inside this short transaction.
    if(ctx.channelId&&/^(meta|store)\./.test(ctx.tenantSig||'')){
      try{await client.query('select provider_ingress_boundary()');}
      catch(e){if(e?.code==='42501')throw new ProviderIngressContextError();throw e;}
    }
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
