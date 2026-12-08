// Round 79: HD_I18N parity guard. The Arabic and English dictionaries must
// cover identical key sets (including nested maps like ph), English values
// must never carry Arabic script, and Arabic values must carry Arabic script
// unless the key is explicitly language-neutral (brand, tags, markup).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../../web/public/app.js', import.meta.url), 'utf8');
const start = src.indexOf('const HD_I18N =');
assert.notEqual(start, -1, 'HD_I18N dictionary must exist');
const end = src.indexOf('};', start) + 2;
const dictExpr = src.slice(src.indexOf('=', start) + 1, end).replace(/;\s*$/, '');
const HD_I18N = vm.runInNewContext('(' + dictExpr + ')');

const walk = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? walk(v, p + k + '.') : [[p + k, v]]));
const AR = new Map(walk(HD_I18N.ar));
const EN = new Map(walk(HD_I18N.en));

test('ar and en dictionaries cover identical key sets', () => {
  assert.deepEqual([...AR.keys()].filter((k) => !EN.has(k)), [], 'keys missing from en');
  assert.deepEqual([...EN.keys()].filter((k) => !AR.has(k)), [], 'keys missing from ar');
});

test('no English value contains Arabic script', () => {
  const bad = [...EN.entries()].filter(([, v]) => /[\u0600-\u06FF]/.test(v)).map(([k]) => k);
  assert.deepEqual(bad, []);
});

test('every Arabic value carries Arabic unless explicitly language-neutral', () => {
  const NEUTRAL = new Set(['brand', 'tagMock', 'qdTotal']);
  const bad = [...AR.keys()].filter((k) => !NEUTRAL.has(k) && !/[\u0600-\u06FF]/.test(AR.get(k)));
  assert.deepEqual(bad, []);
});

test('round79 surfaces are keyed, not hardcoded', () => {
  const required = ['convSuggBtn', 'convSalesBtn', 'qdDraft', 'qdFooter', 'lsTitle', 'lsStFallback',
    'saReady', 'saNoIntent', 'plPickWeek', 'plWeekRow', 'dSat', 'piApproveBtn', 'plApproveScheduleBtn',
    'mpPolicyOn', 'mpRunMsg', 'mpBadDates', 'chCreated', 'chSecretHow', 'chRevoked',
    'authTempPass', 'authNoTenant', 'payMarkedPaid', 'odLoading', 'npForbidden', 'npSaved', 'vBilling'];
  for (const k of required) {
    assert.ok(AR.has(k) && EN.has(k), `missing key ${k}`);
  }
  const codeOnly = src.slice(0, start);
  const gone = ['اقترح ردًا (قالب محلي', 'مساعد البيع: مسودة عرض (mock', 'حالة الرد المحضّر (اختبار محلي فقط)',
    'اعتماد الخطة وجدولتها محليًا', 'المفتاح السري (لن يظهر مرة أخرى)'];
  for (const g of gone) assert.ok(!codeOnly.includes(g), `hardcoded Arabic remains: ${g}`);
});
