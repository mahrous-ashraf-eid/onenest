// Deployment input guards, not an entropy or production-readiness guarantee.
import {isIP} from 'node:net';
const names=['APP_DB_PASSWORD','APP_AUTH_PASSWORD','APP_PLATFORM_PASSWORD'];
export function validateProductionSecrets(env=process.env){
 if(env.NODE_ENV!=='production'&&!env.DATABASE_URL)return;
 const values=names.map(name=>env[name]);
 if(values.some(v=>typeof v!=='string'||Buffer.byteLength(v,'utf8')<32||Buffer.byteLength(v,'utf8')>1024||/[\x00-\x20\x7f]/.test(v)||/change.?me|replace.?me|placeholder|example|_dev\b|password|synthetic|test.only/i.test(v)||new Set(v).size<10)||new Set(values).size!==3)
  throw Error('Production requires three distinct non-placeholder runtime role secrets, 32..1024 UTF-8 bytes, no whitespace/control characters. Generate them with an approved secret manager.');
}
export function bindHost(env=process.env){
 const host=env.BIND_HOST||'127.0.0.1';
 // This release supports a same-host reverse proxy only. No public bind switch.
 if(!isIP(host)||!['127.0.0.1','::1'].includes(host))throw Error('BIND_HOST must be 127.0.0.1 or ::1; use a same-host reverse proxy.');
 return host;
}
