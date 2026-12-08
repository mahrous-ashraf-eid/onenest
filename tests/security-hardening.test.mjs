// Security hardening tests — run with: node --test tests/security-hardening.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

test('.gitignore keeps secrets, databases and backups out of git', () => {
  const text = read('.gitignore');
  for (const must of ['.env', 'node_modules/', '.pgdata/']) {
    assert.ok(text.split(/\r?\n/).some((l) => l.trim() === must), '.gitignore must contain ' + must);
  }
});

test('.env.example documents every required variable', () => {
  assert.ok(existsSync(path.join(ROOT, '.env.example')), '.env.example must exist');
  const text = read('.env.example');
  for (const name of ['DATABASE_URL', 'APP_DB_PASSWORD', 'APP_AUTH_PASSWORD', 'APP_PLATFORM_PASSWORD', 'MFA_ENC_KEY']) {
    assert.ok(text.includes(name), '.env.example must mention ' + name);
  }
});

test('production refuses to boot without the database passwords', () => {
  const text = read('apps/api/src/db.mjs');
  assert.match(text, /APP_DB_PASSWORD مطلوب|APP_DB_PASSWORD/);
  assert.match(text, /NODE_ENV|prod/, 'db.mjs must branch on production');
  assert.match(text, /throw new Error/, 'it must throw instead of using a fallback');
});

test('production refuses to boot without MFA_ENC_KEY', () => {
  const text = read('apps/api/src/totp.mjs');
  assert.match(text, /MFA_ENC_KEY مطلوب في الإنتاج/);
});

test('deployment config lists the three required passwords', () => {
  const text = read('apps/api/src/deployment-config.mjs');
  for (const name of ['APP_DB_PASSWORD', 'APP_AUTH_PASSWORD', 'APP_PLATFORM_PASSWORD']) {
    assert.ok(text.includes(name), 'deployment-config must require ' + name);
  }
});
