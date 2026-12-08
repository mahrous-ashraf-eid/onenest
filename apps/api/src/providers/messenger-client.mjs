import {readBoundedProviderJson} from './bounded-json.mjs';
// عميل إرسال محلي لواجهة Messenger Platform — بلا إعادة محاولة وبلا سلطة إرسال.
// إصدار الواجهة معطى لا ثابت (v19.0 منتهية 2026-05-21؛ الحالي v27.0) وشكل النقاط
// مؤهل 2026-11-23 من المصدر الرسمي: POST /<PAGE_ID>/messages (وثيقة Send API على
// v27.0 — المثال الرسمي graph.facebook.com/v27.0/{PAGE-ID}/messages؛ /me/messages
// لم يعد الشكل الموثق).
// النتيجة acceptance فحسب، والمجهول يُترك للتسوية لا لإعادة الإرسال. رمز الصفحة
// يمرر من عامل مصرّح مستقبلًا؛ في الاختبارات مزوّد محلي وهمي. الرمز لا يُسجَّل.
import { encodeText, decodeAcceptance } from './messenger-wire.mjs';

export async function sendText({ baseUrl, pageId, token, recipientPsid, text, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(baseUrl)) throw new TypeError('invalid-base-url');
  if (typeof pageId !== 'string' || !/^\d{1,32}$/.test(pageId)) throw new TypeError('invalid-page-id');
  if (typeof token !== 'string' || !token) throw new TypeError('invalid-token');
  if (typeof apiVersion !== 'string' || !/^v\d+\.0$/.test(apiVersion)) throw new TypeError('invalid-api-version');
  const body = encodeText({ recipient: recipientPsid, text });
  let httpStatus = 0, json = null, transportFailed = false;
  try {
    const res = await fetchImpl(`${baseUrl}/${apiVersion}/${pageId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    httpStatus = res.status;
    try { json = await readBoundedProviderJson(res); } catch { json = null; }
  } catch { transportFailed = true; }
  if (!transportFailed && httpStatus >= 200 && httpStatus < 300 && json?.recipient_id !== recipientPsid)
    return { state: 'unknown', retrySafe: false };
  return decodeAcceptance({ httpStatus, body: json, transportFailed });
}
