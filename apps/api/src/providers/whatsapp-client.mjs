import {readBoundedProviderJson} from './bounded-json.mjs';
// عميل إرسال محلي لواجهة WhatsApp Cloud — بلا إعادة محاولة وبلا سلطة إرسال.
// إصدار الواجهة معطى لا ثابت: v19.0 انتهت 2026-05-21 والحالي v27.0 (2026-11-04)
// حسب سجل Meta الرسمي؛ إعادة تأهيل شكل النقاط على الإصدار الحالي واجبة قبل أي إرسال حي.
// النتيجة acceptance فحسب، والمجهول يُترك للتسوية لا لإعادة الإرسال. العنوان
// والرمز يمرران من عامل مصرّح مستقبلًا؛ في الاختبارات مزوّد محلي وهمي. الرمز
// لا يُسجَّل ولا يظهر في أي نتيجة.
import { encodeServiceText, decodeAcceptance } from './whatsapp-wire.mjs';

export async function sendServiceText({ baseUrl, phoneNumberId, token, recipient, text, callbackId, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(baseUrl)) throw new TypeError('invalid-base-url');
  if (typeof phoneNumberId !== 'string' || !/^\d{1,32}$/.test(phoneNumberId)) throw new TypeError('invalid-phone-number-id');
  if (typeof token !== 'string' || !token) throw new TypeError('invalid-token');
  if (typeof apiVersion !== 'string' || !/^v\d+\.0$/.test(apiVersion)) throw new TypeError('invalid-api-version');
  const body = encodeServiceText({ recipient, text, callbackId });
  let httpStatus = 0, json = null, transportFailed = false;
  try {
    const res = await fetchImpl(`${baseUrl}/${apiVersion}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    httpStatus = res.status;
    try { json = await readBoundedProviderJson(res); } catch { json = null; }
  } catch { transportFailed = true; }
  return decodeAcceptance({ httpStatus, body: json, transportFailed });
}
