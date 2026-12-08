// prod-guard: refuses to start a server in production when a required secret is
// missing or is still a known demo value. In development it only warns, so the
// demo keeps working exactly as before.
const DEMO_VALUES = new Set([
  'demo1234', 'demo-owner-key', 'staff1234', 'demo-fh-key', 'owner123', '1234',
  'CHANGE_ME', 'CHANGE_ME_FH_KEY', 'demo-qr-secret-not-real', 'demo', 'password',
  'wakeel_app_dev', 'wakeel_auth_dev', 'wakeel_platform_dev', '0000', 'change-me',
]);

function isWeak(value, minLength) {
  if (value === undefined || value === null) return true;
  const s = String(value).trim();
  if (s === '') return true;
  if (DEMO_VALUES.has(s.toLowerCase())) return true;
  return s.length < (minLength || 8);
}

function isProduction() {
  return process.env.NODE_ENV === 'production' || process.env.FH_PROD === '1';
}

// list: [{ name, minLength?, why? }]
function guard(list) {
  const bad = list.filter((x) => isWeak(process.env[x.name], x.minLength));
  if (bad.length === 0) return { ok: true, missing: [] };
  const names = bad.map((x) => x.name).join(', ');
  const why = bad.map((x) => x.why).filter(Boolean).join(' ');
  if (isProduction()) {
    console.error('[security] refusing to start: ' + names + ' must be set to real values before production.' + (why ? ' ' + why : ''));
    process.exit(1);
  }
  console.warn('[security] demo/default secrets in use: ' + names + ' — acceptable for a local demo, must be set before production.');
  return { ok: false, missing: bad.map((x) => x.name) };
}

export { guard, isWeak, isProduction, DEMO_VALUES };
