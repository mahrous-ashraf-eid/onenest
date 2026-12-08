// حساب خانات حجز الخدمات — محض بلا قاعدة بيانات (التصميم: docs/service-booking-design.md).
// الخانات تُشتق من نوافذ التوافر الأسبوعية ناقص التعتيم، بمنطقة المستأجر IANA، وتُخزن اللحظات UTC.

const fmtCache = new Map();
function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTimezone(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

// إزاحة المنطقة عن UTC بالدقائق عند لحظة معيّنة (يعتمد IANA لا إزاحة ثابتة — صحيح عبر DST)
function offsetMinutes(utcMs, tz) {
  const parts = {};
  for (const p of formatter(tz).formatToParts(new Date(utcMs))) parts[p.type] = p.value;
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return (asUtc - utcMs) / 60000;
}

// تحويل وقت حائط محلي (سنة/شهر/يوم/دقيقة من اليوم) إلى لحظة UTC — تكراران لثبات الإزاحة
export function localToUtcMs(y, mo, d, minuteOfDay, tz) {
  let guess = Date.UTC(y, mo - 1, d, 0, minuteOfDay);
  for (let i = 0; i < 2; i++) guess = Date.UTC(y, mo - 1, d, 0, minuteOfDay) - offsetMinutes(guess, tz) * 60000;
  return guess;
}

// أجزاء وقت الحائط كاملة (مع دقيقة اليوم) للتحقق بالذهاب والعودة
function wallParts(date, tz) {
  const parts = {};
  for (const p of formatter(tz).formatToParts(date)) parts[p.type] = p.value;
  return { y: +parts.year, mo: +parts.month, d: +parts.day, min: (+parts.hour % 24) * 60 + (+parts.minute) };
}

// تحويل صارم: وقت حائط غير موجود (فجوة DST) يُرفض بـ null — لا إزاحة صامتة لساعة أخرى.
// وقت مكرر (طيّ DST) يُحسم بشكل حتمي لأول وقوع (اللحظة الأبكر UTC) — سلوك معلن، لا اختيار صامت.
export function wallToUtcMs(y, mo, d, minuteOfDay, tz) {
  const ms = localToUtcMs(y, mo, d, minuteOfDay, tz);
  const back = wallParts(new Date(ms), tz);
  if (back.y !== y || back.mo !== mo || back.d !== d || back.min !== minuteOfDay) return null;
  const earlier = ms - 3600000;
  const b2 = wallParts(new Date(earlier), tz);
  if (b2.y === y && b2.mo === mo && b2.d === d && b2.min === minuteOfDay) return earlier;
  return ms;
}

function localParts(date, tz) {
  const parts = {};
  for (const p of formatter(tz).formatToParts(date)) parts[p.type] = p.value;
  return { y: +parts.year, mo: +parts.month, d: +parts.day };
}

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

// availability: [{weekday, start_min, end_min}]؛ blackouts/busy: [{startsAt|starts_at, endsAt|ends_at}] بأي صيغة وقت
export function computeSlots({ durationMinutes, bufferMinutes = 0, capacityPerSlot = 1, windowDays = 30,
  availability = [], blackouts = [], busy = [], timezone, now = new Date() }) {
  if (!isValidTimezone(timezone)) throw new Error('invalid timezone');
  const step = durationMinutes + bufferMinutes;
  const bl = blackouts.map((b) => [+new Date(b.startsAt ?? b.starts_at), +new Date(b.endsAt ?? b.ends_at)]);
  const bs = busy.map((b) => [+new Date(b.startsAt ?? b.starts_at), +new Date(b.endsAt ?? b.ends_at)]);
  const byWeekday = new Map();
  for (const w of availability) {
    if (!byWeekday.has(w.weekday)) byWeekday.set(w.weekday, []);
    byWeekday.get(w.weekday).push([w.start_min ?? w.startMin, w.end_min ?? w.endMin]);
  }
  const out = [];
  const startLocal = localParts(now, timezone);
  for (let day = 0; day < windowDays; day++) {
    const dayUtcMs = Date.UTC(startLocal.y, startLocal.mo - 1, startLocal.d + day);
    const wd = new Date(dayUtcMs).getUTCDay(); // يوم الأسبوع لذلك التاريخ ثابت بلا منطقة
    const windows = byWeekday.get(wd) || [];
    const y = +new Date(dayUtcMs).toISOString().slice(0, 4), mo = +new Date(dayUtcMs).toISOString().slice(5, 7), dd = +new Date(dayUtcMs).toISOString().slice(8, 10);
    for (const [wStart, wEnd] of windows) {
      const seen = new Set();
      for (let m = wStart; m + durationMinutes <= wEnd; m += step) {
        // صرامة DST: خانة تبدأ أو تنتهي في فجوة غير موجودة تُستبعد (لا إزاحة صامتة)،
        // والطيّ يُحسم لأول وقوع، والتكرارات الناتجة تُزال — لا خانة معروضة تخفي انتهاك توافر.
        const startsMs = wallToUtcMs(y, mo, dd, m, timezone);
        const endsMs = wallToUtcMs(y, mo, dd, m + durationMinutes, timezone);
        if (startsMs === null || endsMs === null) continue;
        // المدة الحقيقية = المدة المهيأة تمامًا: خانة تعبر تحول DST (فجوة/طيّ) بمدة فعلية
        // ناقصة أو زائدة تُستبعد — الحجز يحجز طول الخدمة الحقيقي لا طولًا جداريًا وهميًا
        if (endsMs - startsMs !== durationMinutes * 60000) continue;
        if (seen.has(startsMs)) continue;
        seen.add(startsMs);
        if (startsMs <= +now) continue; // لا خانات بدأت أو مضت — لا عرض لخانة جارية
        if (bl.some(([s, e]) => overlaps(startsMs, endsMs, s, e))) continue;
        const taken = bs.filter(([s, e]) => overlaps(startsMs, endsMs, s, e)).length;
        const remaining = capacityPerSlot - taken;
        if (remaining <= 0) continue;
        out.push({ startsAt: new Date(startsMs).toISOString(), endsAt: new Date(endsMs).toISOString(), remaining });
      }
    }
  }
  return out;
}
