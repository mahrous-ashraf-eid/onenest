// ترميز سلكي فقط لمحوّل نشر إنستجرام المحلي (P4): بلا HTTP ولا أسرار ولا سلطة
// نشر. الحقائق الموثقة فقط (docs/provider-requirements-2026-11-22.md):
// دورة حاوية-وسائط ثم نشر؛ الحاوية تنتهي (EXPIRED) بعد 24 ساعة؛ سعة النشر لا
// تُثبَّت رقميًا (تعارض 100/50 في الدليل) — تُقرأ من content_publishing_limit
// وغيابها أو غموضها = إيقاف لا افتراض. لا خلط لأسماء أذونات تدفقات الدخول هنا.
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\s\x00-\x1f]/u.test(v);
const igUser = v => typeof v === 'string' && /^\d{1,32}$/.test(v);
const result = (state, extra = {}) => ({ state, ...extra });

export function encodeCreateContainer({ igUserId, imageUrl, caption }) {
  if (!igUser(igUserId)) throw new TypeError('unsupported-ig-user');
  if (typeof imageUrl !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::\d+)?\/\S{1,1900}$/i.test(imageUrl)) throw new TypeError('invalid-image-url');
  if (typeof caption !== 'string' || !caption.trim() || caption.length > 2200 || caption.includes('\0')) throw new TypeError('invalid-caption');
  return { image_url: imageUrl, caption };
}

export function encodePublish({ creationId }) {
  if (!identifier(creationId)) throw new TypeError('invalid-creation-id');
  return { creation_id: creationId };
}

// القبول = معرّف حاوية/نشر فحسب: ليس نشرًا ولا تسليمًا. الغموض = unknown للتسوية.
export function decodeCreation({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body) && identifier(body.id))
    return result('accepted', { containerId: body.id, retrySafe: false });
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}

export function decodePublish({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body) && identifier(body.id))
    return result('accepted', { publishId: body.id, retrySafe: false });
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}

// حالة الحاوية: FINISHED فقط صالحة للنشر؛ EXPIRED (24 ساعة موثقة) يمنع النشر؛
// ERROR فشل صريح؛ IN_PROGRESS ليس جاهزًا؛ أي شيء آخر = unknown بلا تخمين.
export function decodeContainerStatus({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body) && identifier(body.id)) {
    const s = body.status_code;
    if (s === 'FINISHED') return result('ready', { containerId: body.id, retrySafe: false });
    if (s === 'EXPIRED') return result('expired', { containerId: body.id, retrySafe: false });
    if (s === 'ERROR') return result('error', { containerId: body.id, retrySafe: false });
    if (s === 'IN_PROGRESS' || s === 'PUBLISHED') return result('pending', { containerId: body.id, containerStatus: s, retrySafe: false });
    return result('unknown', { retrySafe: false });
  }
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}

// حدّ النشر يُقرأ من المزوّد ولا يُفترض: غياب الحقول أو غموضها = unknown = إيقاف.
export function decodePublishingLimit({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body)
      && Array.isArray(body.data) && body.data.length === 1 && plain(body.data[0])
      && Number.isSafeInteger(body.data[0].quota_usage) && body.data[0].quota_usage >= 0
      && Number.isSafeInteger(body.data[0].quota_total) && body.data[0].quota_total > 0)
    return result('known', { quotaUsage: body.data[0].quota_usage, quotaTotal: body.data[0].quota_total, retrySafe: false });
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}
