// Local demo owner. Creates (or resets) one operator account for trying the owner console on your own PC.
// Prints a one-time password here only. You must change it on first sign-in, and MFA is required after that.
// Refuses to run when NODE_ENV=production. Usage (from the project folder):  npm run owner:demo
import { spawnSync } from 'node:child_process';
if (process.env.NODE_ENV === 'production') { console.error('Refusing to create a demo owner in production.'); process.exit(1); }
const email = (process.argv[2] || 'owner@onenest.local').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+$/.test(email)) { console.error('Usage: npm run owner:demo -- owner@your-email'); process.exit(1); }
const r = spawnSync(process.execPath, [new URL('./grant-operator.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), email, 'OneNest owner'], { stdio: 'inherit', env: { ...process.env, PLATFORM_ADMINS: email } });
console.log('\nOpen http://localhost:8787/admin.html and sign in with the email above and the one-time password printed above.');
process.exit(r.status ?? 1);
