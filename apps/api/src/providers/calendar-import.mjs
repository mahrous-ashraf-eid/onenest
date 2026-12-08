// مستورد تقويم خارجي محلي موسوم (ics-fixture): يحلل نص ICS مبسطًا بلا أي شبكة.
// صارم قصده: التواريخ العائمة (بلا Z) مرفوضة — الخانات الحساسة للمنطقة لا تُبنى
// على التخمين. ليس محلل ICS عامًا؛ يكفي عقد الاستيراد المحلي حتى مزود حي مصرّح.
const MAX_EVENTS = 200, MAX_LINE = 500;

function parseStamp(v) {
  const m = String(v).trim().match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) throw new Error(`طابع زمني غير صالح أو بلا منطقة (Z مطلوبة): ${String(v).slice(0, 40)}`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  if (isNaN(+d)) throw new Error('طابع زمني غير صالح');
  return d.toISOString();
}

export function parseIcsFixture(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('نص التقويم فارغ');
  if (text.length > 200_000) throw new Error('نص التقويم يتجاوز الحد');
  const lines = text.split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length > MAX_LINE) throw new Error('سطر يتجاوز الحد');
    if (line === 'BEGIN:VEVENT') { if (cur) throw new Error('VEVENT متداخل'); cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (!cur) throw new Error('END:VEVENT بلا BEGIN');
      if (!cur.uid) throw new Error('حدث بلا UID');
      const cancelled = String(cur.status || '').toUpperCase() === 'CANCELLED';
      if (!cancelled) {
        if (!cur.dtstart || !cur.dtend) throw new Error('حدث بلا UID/DTSTART/DTEND');
        const startsAt = parseStamp(cur.dtstart), endsAt = parseStamp(cur.dtend);
        if (!(+new Date(startsAt) < +new Date(endsAt))) throw new Error('نهاية الحدث قبل بدايته');
        events.push({ uid: cur.uid.slice(0, 200), startsAt, endsAt, summary: (cur.summary || '').slice(0, 200), cancelled: false });
      } else events.push({ uid: cur.uid.slice(0, 200), startsAt: null, endsAt: null, summary: '', cancelled: true });
      if (events.length > MAX_EVENTS) throw new Error('عدد الأحداث يتجاوز الحد');
      cur = null; continue;
    }
    if (!cur) continue; // أسطر خارج VEVENT (ترويسات التقويم) تُتجاهل
    const idx = line.indexOf(':');
    if (idx < 1) continue;
    const key = line.slice(0, idx).split(';')[0].toUpperCase();
    const val = line.slice(idx + 1);
    if (key === 'UID') cur.uid = val;
    else if (key === 'DTSTART') cur.dtstart = val;
    else if (key === 'DTEND') cur.dtend = val;
    else if (key === 'SUMMARY') cur.summary = val;
    else if (key === 'STATUS') cur.status = val;
  }
  if (cur) throw new Error('VEVENT غير مغلق');
  return events;
}
