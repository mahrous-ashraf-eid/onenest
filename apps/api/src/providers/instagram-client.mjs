import {readBoundedProviderJson} from './bounded-json.mjs';
// عميل نشر إنستجرام محلي (P4): بلا إعادة محاولة وبلا سلطة نشر. إصدار الواجهة معطى
// لا ثابت (v19.0 منتهية 2026-05-21؛ الحالي v27.0 حسب سجل Meta الرسمي 2026-11-23). كل نتيجة فكّ
// acceptance/status فحسب؛ المجهول للتسوية. الرمز لا يُسجَّل؛ fetch محقون؛ في
// الاختبارات مزوّد محلي وهمي.
import { encodeCreateContainer, encodePublish, decodeCreation, decodePublish, decodeContainerStatus, decodePublishingLimit } from './instagram-wire.mjs';

const okBase = (u) => typeof u === 'string' && /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(u);
const okToken = (t) => typeof t === 'string' && !!t;
const okUser = (u) => typeof u === 'string' && /^\d{1,32}$/.test(u);
const okVer = (v) => typeof v === 'string' && /^v\d+\.0$/.test(v);

async function call(fetchImpl, url, { method = 'GET', token, body, timeoutMs }) {
  let httpStatus = 0, json = null, transportFailed = false;
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    httpStatus = res.status;
    try { json = await readBoundedProviderJson(res); } catch { json = null; }
  } catch { transportFailed = true; }
  return { httpStatus, body: json, transportFailed };
}

export async function checkPublishingLimit({ baseUrl, igUserId, token, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (!okBase(baseUrl) || !okUser(igUserId) || !okToken(token) || !okVer(apiVersion)) throw new TypeError('invalid-request');
  return decodePublishingLimit(await call(fetchImpl, `${baseUrl}/${apiVersion}/${igUserId}/content_publishing_limit`, { token, timeoutMs }));
}

export async function createContainer({ baseUrl, igUserId, token, imageUrl, caption, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (!okBase(baseUrl) || !okToken(token) || !okVer(apiVersion)) throw new TypeError('invalid-request');
  const body = encodeCreateContainer({ igUserId, imageUrl, caption });
  return decodeCreation(await call(fetchImpl, `${baseUrl}/${apiVersion}/${igUserId}/media`, { method: 'POST', token, body, timeoutMs }));
}

export async function getContainerStatus({ baseUrl, containerId, token, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (!okBase(baseUrl) || !okToken(token) || !okVer(apiVersion) || typeof containerId !== 'string' || !/^\d{1,32}$/.test(containerId)) throw new TypeError('invalid-request');
  const response = await call(fetchImpl, `${baseUrl}/${apiVersion}/${containerId}?fields=status_code`, { token, timeoutMs });
  if (response.httpStatus >= 200 && response.httpStatus < 300 && response.body?.id !== containerId)
    return { state: 'unknown', retrySafe: false };
  return decodeContainerStatus(response);
}

export async function publishContainer({ baseUrl, igUserId, token, creationId, fetchImpl = fetch, timeoutMs = 10000, apiVersion = 'v27.0' }) {
  if (!okBase(baseUrl) || !okUser(igUserId) || !okToken(token) || !okVer(apiVersion)) throw new TypeError('invalid-request');
  const body = encodePublish({ creationId });
  return decodePublish(await call(fetchImpl, `${baseUrl}/${apiVersion}/${igUserId}/media_publish`, { method: 'POST', token, body, timeoutMs }));
}
