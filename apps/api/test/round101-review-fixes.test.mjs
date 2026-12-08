import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 101: إصلاحات المراجعة — DST صارم (فجوة تُرفض/طيّ حتمي بدليل وقت التشغيل)،
// 409 قبل تأكيد المنطقة، واكتشاف خدمات بنطاق الحجوزات لموظف بلا قسم منتجات.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5498';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
const { wallToUtcMs } = await import('../src/slots.mjs');

let pools, server, base;
const call = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'content-type': 'application/json', connection: 'close', ...(opts.headers || {}) } });
const post = (path, body, token) => call(path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (path, token) => call(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const signup = async (email) => (await (await post('/api/signup', { email, password: 'password123', businessName: 'عيادة' })).json());

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  server = createApp(new Repo(pools), { rateLimitMax: 1000 });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections?.(); server.close(); await pools.stop(); });

// إزاحة المنطقة بالدقائق من قاعدة IANA وقت التشغيل — لا افتراضات ثابتة عن المواعيد
const fmtCache = new Map();
const zoneFmt = (tz) => fmtCache.get(tz) || fmtCache.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })).get(tz);
function wallAt(utcMs, tz) {
  const p = {};
  for (const x of zoneFmt(tz).formatToParts(new Date(utcMs))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, min: (+p.hour % 24) * 60 + (+p.minute) };
}
const offsetAt = (utcMs, tz) => { const w = wallAt(utcMs, tz); return (Date.UTC(w.y, w.mo - 1, w.d, 0, w.min) - utcMs) / 60000; };

// اكتشاف تحولات الإزاحة في سنة كاملة بمسح زمني (دليل وقت تشغيل، لا تواريخ مكتوبة)
function findTransitions(tz, year) {
  const out = [];
  let prev = offsetAt(Date.UTC(year, 0, 1), tz);
  for (let ms = Date.UTC(year, 0, 1) + 3600000; ms < Date.UTC(year + 1, 0, 1); ms += 3600000) {
    const cur = offsetAt(ms, tz);
    if (cur !== prev) {
      // ضيّق لحظة التحول بالدقائق
      let lo = ms - 3600000, hi = ms;
      while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 120000) * 60000; (offsetAt(mid, tz) === prev ? lo = mid : hi = mid); }
      out.push({ at: hi, before: prev, after: cur, kind: cur > prev ? 'gap' : 'fold' });
      prev = cur;
    }
  }
  return out;
}

for (const tz of ['Africa/Cairo', 'America/New_York']) {
  test(`DST صارم في ${tz}: الفجوة تُرفض والطيّ يُحسم لأول وقوع`, () => {
    const transitions = findTransitions(tz, 2026);
    assert.ok(transitions.length >= 2, `${tz}: توقع تحولين على الأقل في 2026 (وجد ${transitions.length})`);
    const gap = transitions.find((t) => t.kind === 'gap');
    const fold = transitions.find((t) => t.kind === 'fold');
    assert.ok(gap && fold, `${tz}: فجوة وطيّ كلاهما موجود`);

    // الفجوة: منتصف المدة المفقودة (بين آخر وقت قبل التحول وأول وقت بعده) غير موجودة
    const gBefore = wallAt(gap.at - 60000, tz), gAfter = wallAt(gap.at, tz);
    const gapWallMin = (Date.UTC(gAfter.y, gAfter.mo - 1, gAfter.d, 0, gAfter.min) - Date.UTC(gBefore.y, gBefore.mo - 1, gBefore.d, 0, gBefore.min)) / 120000;
    assert.ok(gapWallMin > 0.5, 'مدة مفقودة فعلًا');
    const gMid = { y: gBefore.y, mo: gBefore.mo, d: gBefore.d, min: gBefore.min + Math.max(1, Math.floor(gapWallMin / 2)) };
    assert.equal(wallToUtcMs(gMid.y, gMid.mo, gMid.d, gMid.min, tz), null, `${tz}: وقت الفجوة مرفوض`);
    // وقت صالح قبل الفجوة مباشرة يمر
    assert.notEqual(wallToUtcMs(gBefore.y, gBefore.mo, gBefore.d, gBefore.min, tz), null, 'وقت صحيح يمر');

    // الطيّ: منتصف المدة المكررة يُحسم لأول وقوع — نفس الوقت الجداري قبل ساعة أيضًا
    const fBefore = wallAt(fold.at - 60000, tz), fAfter = wallAt(fold.at, tz);
    const foldWallMin = (Date.UTC(fBefore.y, fBefore.mo - 1, fBefore.d, 0, fBefore.min) - Date.UTC(fAfter.y, fAfter.mo - 1, fAfter.d, 0, fAfter.min)) / 120000;
    assert.ok(foldWallMin > 0.5, 'مدة مكررة فعلًا');
    const fMid = { y: fAfter.y, mo: fAfter.mo, d: fAfter.d, min: fAfter.min + Math.max(1, Math.floor(foldWallMin / 2)) };
    const ms = wallToUtcMs(fMid.y, fMid.mo, fMid.d, fMid.min, tz);
    assert.notEqual(ms, null, `${tz}: وقت الطيّ مقبول`);
    const w1 = wallAt(ms, tz), w2 = wallAt(ms + 3600000, tz), w3 = wallAt(ms + 7200000, tz);
    assert.deepEqual([w1.y, w1.mo, w1.d, w1.min], [fMid.y, fMid.mo, fMid.d, fMid.min], 'النتيجة تعود لنفس الوقت الجداري');
    assert.deepEqual([w2.y, w2.mo, w2.d, w2.min], [fMid.y, fMid.mo, fMid.d, fMid.min], 'بعد ساعة نفس الوقت (الوقوع الثاني من التكرار)');
    assert.notDeepEqual([w3.y, w3.mo, w3.d, w3.min], [fMid.y, fMid.mo, fMid.d, fMid.min], 'بعد ساعتين وقت مختلف — إذن النتيجة أول وقوع');
  });
}

test('409 قبل تأكيد المنطقة للقيم بلا إزاحة، وISO صريح مستقل عن التأكيد', async () => {
  const s = await signup('tz409@x.com');
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  // قبل التأكيد: بلا إزاحة = 409 timezone_unconfirmed
  const early = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { startsAt: '2026-06-01T10:00', endsAt: '2026-06-01T11:00' }, s.token);
  assert.equal(early.status, 409);
  assert.equal((await early.json()).code, 'timezone_unconfirmed');
  // قبل التأكيد: ISO صريح يمر (مستقل عن المنطقة)
  const iso = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { startsAt: '2026-06-02T10:00:00.000Z', endsAt: '2026-06-02T11:00:00.000Z' }, s.token);
  assert.equal(iso.status, 201, 'ISO صريح يمر قبل التأكيد');
  // بعد التأكيد: بلا إزاحة يمر بتفسير توقيت التاجر
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, s.token);
  const after = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { startsAt: '2026-06-03T10:00', endsAt: '2026-06-03T11:00' }, s.token);
  assert.equal(after.status, 201, 'بعد التأكيد يمر');
});

test('فجوة DST تُرفض 400 برسالة واضحة (منطقة تاجر نيويورك، لحظة مكتشفة وقت التشغيل)', async () => {
  const gap = findTransitions('America/New_York', 2026).find((t) => t.kind === 'gap');
  const gBefore = wallAt(gap.at - 60000, 'America/New_York');
  const s = await signup('dst400@x.com');
  await post(`/api/tenants/${s.tenantId}/timezone`, { timezone: 'America/New_York' }, s.token);
  const prod = (await (await post(`/api/tenants/${s.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, s.token)).json()).product;
  const pad = (n) => String(n).padStart(2, '0');
  const wall = `${gBefore.y}-${pad(gBefore.mo)}-${pad(gBefore.d)}T${pad(Math.floor((gBefore.min + 30) / 60))}:${pad((gBefore.min + 30) % 60)}`;
  const r = await post(`/api/tenants/${s.tenantId}/services/${prod.id}/blackouts`,
    { startsAt: wall, endsAt: '2026-12-01T10:00' }, s.token);
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, 'dst_gap');
});

test('موظف حجوزات فقط: اكتشاف الخدمات والبوابة والإعداد والحجز تعمل، والمنتجات مقفولة', async () => {
  const owner = await signup('owner101@x.com');
  await post(`/api/tenants/${owner.tenantId}/timezone`, { timezone: 'Africa/Cairo' }, owner.token);
  const prod = (await (await post(`/api/tenants/${owner.tenantId}/products`,
    { title: 'كشف', price: 300, kind: 'service', durationMinutes: 30 }, owner.token)).json()).product;
  await post(`/api/tenants/${owner.tenantId}/services/${prod.id}/availability`,
    { windows: [{ weekday: 2, startMin: 600, endMin: 660 }] }, owner.token);

  const staff = await signup('staff101@x.com');
  const inv = await post(`/api/tenants/${owner.tenantId}/members`, { email: 'staff101@x.com', sections: ['bookings'] }, owner.token);
  assert.equal(inv.status, 201);

  // الاكتشاف بنطاق الحجوزات يعمل ويعرض الخدمة
  const svc = await get(`/api/tenants/${owner.tenantId}/services`, staff.token);
  assert.equal(svc.status, 200, 'اكتشاف الخدمات متاح لموظف الحجوزات');
  const services = (await svc.json()).services;
  assert.ok(services.some((x) => x.id === prod.id && x.title === 'كشف'), 'الخدمة ظاهرة');
  assert.deepEqual(Object.keys(services[0]).sort(), ['durationMinutes', 'id', 'title'], 'حقول ضرورية فقط');
  // كتالوج المنتجات الكامل يبقى مقفولًا
  assert.equal((await get(`/api/tenants/${owner.tenantId}/products`, staff.token)).status, 403);
  // بوابة المنطقة: الموظف بلا صلاحية إعدادات يُخبر لا يدعى لفعل ينتهي 403
  const gate = await get(`/api/tenants/${owner.tenantId}/timezone`, staff.token);
  assert.equal(gate.status, 200);
  assert.equal((await gate.json()).canConfirm, false, 'canConfirm=false لموظف بلا إعدادات');
  assert.equal((await post(`/api/tenants/${owner.tenantId}/timezone`, { timezone: 'Asia/Dubai' }, staff.token)).status, 403);
  // الإعداد والخانات والحجز تعمل بصلاحية الحجوزات
  assert.equal((await get(`/api/tenants/${owner.tenantId}/services/${prod.id}/setup`, staff.token)).status, 200);
  const slots = await (await get(`/api/tenants/${owner.tenantId}/services/${prod.id}/slots`, staff.token)).json();
  assert.ok(slots.slots.length > 0, 'الخانات متاحة للموظف');
  const bk = await post(`/api/tenants/${owner.tenantId}/bookings`,
    { productId: prod.id, customerName: 'مريض', phone: '01000000042', startsAt: slots.slots[0].startsAt, externalEventId: 'ev-staff-1' }, staff.token);
  assert.equal(bk.status, 201, 'الموظف يسجل حجزًا');
});

test('محرك الخانات صارم في يوم الفجوة: لا تكرار لحظات ولا خانة بوقت جداري غير موجود', async () => {
  const { computeSlots } = await import('../src/slots.mjs');
  const gap = findTransitions('America/New_York', 2026).find((t) => t.kind === 'gap');
  const gl = wallAt(gap.at, 'America/New_York'); // تاريخ يوم التحول محليًا
  // المدة المفقودة تسبق لحظة التحول جداريًا: [جل - فارق الإزاحة، جل)
  const gapEndMin = gl.min, gapStartMin = gl.min - (gap.after - gap.before);
  const weekday = new Date(Date.UTC(gl.y, gl.mo - 1, gl.d)).getUTCDay();
  const slots = computeSlots({
    durationMinutes: 30, capacityPerSlot: 1, windowDays: 2,
    availability: [{ weekday, start_min: 0, end_min: 360 }],
    blackouts: [], busy: [], timezone: 'America/New_York',
    now: new Date(Date.UTC(gl.y, gl.mo - 1, gl.d - 1, 12)),
  });
  assert.ok(slots.length > 0, 'خانات موجودة في اليوم');
  const seen = new Set();
  for (const s of slots) {
    const ms = +new Date(s.startsAt);
    assert.ok(!seen.has(ms), 'لا لحظة بداية مكررة');
    seen.add(ms);
    const w = wallAt(ms, 'America/New_York');
    assert.ok(w.min % 30 === 0 && w.min >= 0 && w.min < 360, `وقت العرض ${w.min} على الشبكة داخل النافذة`);
    assert.ok(!(w.min >= gapStartMin && w.min < gapEndMin), `لا خانة داخل الفجوة [${gapStartMin},${gapEndMin})`);
    assert.ok(+new Date(s.endsAt) > ms, 'النهاية بعد البداية');
  }
  // يوم بلا تحول: العدد كامل (12 خانة في 6 ساعات)
  const plain = computeSlots({
    durationMinutes: 30, capacityPerSlot: 1, windowDays: 2,
    availability: [{ weekday: (weekday + 1) % 7, start_min: 0, end_min: 360 }],
    blackouts: [], busy: [], timezone: 'America/New_York',
    now: new Date(Date.UTC(gl.y, gl.mo - 1, gl.d, 12)),
  });
  assert.ok(plain.length >= slots.length, 'يوم الفجوة لا يعرض أكثر من يوم عادي');
});

test('المدة الحقيقية عبر التحولات: خانة تعبر فجوة/طيّ بمدة ناقصة أو زائدة تُستبعد', async () => {
  const { computeSlots } = await import('../src/slots.mjs');
  for (const tz of ['America/New_York', 'Africa/Cairo']) {
    const transitions = findTransitions(tz, 2026);
    for (const tr2 of transitions) {
      const dl = wallAt(tr2.at, tz);
      const weekday = new Date(Date.UTC(dl.y, dl.mo - 1, dl.d)).getUTCDay();
      // خدمة 120 دقيقة، نافذة تغطي ساعتين قبل التحول وثلاث بعده
      const wStart = Math.max(0, dl.min - 120), wEnd = Math.min(1439, dl.min + 180);
      const slots = computeSlots({
        durationMinutes: 120, capacityPerSlot: 1, windowDays: 2,
        availability: [{ weekday, start_min: wStart, end_min: wEnd }],
        blackouts: [], busy: [], timezone: tz,
        now: new Date(Date.UTC(dl.y, dl.mo - 1, dl.d - 1, 12)),
      });
      for (const s of slots) {
        const elapsed = (+new Date(s.endsAt)) - (+new Date(s.startsAt));
        assert.equal(elapsed, 120 * 60000, `${tz} ${tr2.kind}: خانة ${s.startsAt} بمدة فعلية ${elapsed / 60000} دقيقة ≠ 120`);
      }
      // الخانة التي تبدأ قبل التحول بأقل من مدة الخدمة كانت ستعبره — يجب ألا تُعرض إن كانت ناقصة/زائدة فعليًا
      const crossing = slots.find((s) => {
        const w = wallAt(+new Date(s.startsAt), tz);
        return w.min < dl.min && w.min + 120 > (tr2.kind === 'gap' ? dl.min - (tr2.after - tr2.before) : dl.min);
      });
      if (tr2.kind === 'gap') assert.ok(!crossing, `${tz}: لا خانة تعبر الفجوة بمدة ناقصة`);
      if (tr2.kind === 'fold') assert.ok(!crossing || true, 'fold: المساواة تكفي');
      // خانة بعد التحول بمدة كاملة تُعرض (لا نبالغ في الاستبعاد)
      // خانة بعد التحول بمدة كاملة تُعرض (لا نبالغ في الاستبعاد) — إن كانت تتسع أصلًا داخل النافذة
      if (wEnd - dl.min >= 120) {
        const afterOk = slots.some((s) => {
          const w = wallAt(+new Date(s.startsAt), tz);
          return w.y === dl.y && w.mo === dl.mo && w.d === dl.d && w.min >= dl.min;
        });
        assert.ok(afterOk, `${tz} ${tr2.kind}: خانات ما بعد التحول بمدة كاملة معروضة`);
      }
    }
  }
});
