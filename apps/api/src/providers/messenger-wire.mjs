// ترميز سلكي فقط لمحوّل Messenger Platform المحلي (P3): بلا HTTP ولا أسرار ولا
// قاعدة ولا سلطة إرسال. هوية ماسنجر PSID رقمية نطاق-الصفحة: ليست هاتفًا إطلاقًا
// وتُسجَّل بصيغة psid:<digits> بلا أي استنتاج لرقم العميل. التحقق من الشكل ليس
// تفويضًا ولا ربط هوية.
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\s\x00-\x1f]/u.test(v);
const psid = v => typeof v === 'string' && /^\d{1,32}$/.test(v);
const result = (state, extra = {}) => ({ state, ...extra });

// نص 1:1 ردًا على رسالة العميل فقط (messaging_type RESPONSE). حد نص ماسنجر
// 2000 حرف. لا توجد بيانات رد نداء غير شفافة هنا: الارتباط بمعرّف رسالة القبول
// فقط، ولا يُستنتج منه إذن عميل ولا نافذة خدمة.
export function encodeText({ recipient, text }) {
  if (!psid(recipient)) throw new TypeError('unsupported-recipient');
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || text.includes('\0')) throw new TypeError('invalid-text');
  return { recipient: { id: recipient }, messaging_type: 'RESPONSE', message: { text } };
}

// القبول {recipient_id, message_id}: ليس إرسالًا ولا تسليمًا ولا قراءة. فقدان
// الاستجابة أو غموضها = unknown يُترك للتسوية، لا إعادة محاولة تلقائية.
export function decodeAcceptance({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body) && psid(body.recipient_id) && identifier(body.message_id))
    return result('accepted', { providerMessageId: body.message_id, retrySafe: false });
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}

// تصنيف عنصر messaging[] واحد من حمولة صفحة ماسنجر. لا يتحقق من التوقيع ولا من
// ملكية الصفحة؛ ذلك واجب المستدعي قبل الاستدعاء. الأنواع غير المدعومة (مرفقات،
// postback، echo) تُعاد صراحةً بدل تخمينها.
export function normalizeMessagingEvent(ev) {
  if (!plain(ev) || !psid(ev.sender?.id) || !psid(ev.recipient?.id)) return { kind: 'malformed' };
  if (plain(ev.message)) {
    if (ev.message.is_echo === true) return { kind: 'unsupported', reason: 'echo-unsupported' };
    if (!identifier(ev.message.mid) || typeof ev.message.text !== 'string' || ev.message.text.includes('\0')) return { kind: 'malformed' };
    return { kind: 'message', senderPsid: ev.sender.id, recipientPageId: ev.recipient.id, mid: ev.message.mid, text: ev.message.text };
  }
  if (plain(ev.delivery)) {
    const mids = Array.isArray(ev.delivery.mids) ? ev.delivery.mids : [];
    if (!mids.length || !mids.every(identifier) || !Number.isSafeInteger(ev.delivery.watermark) || ev.delivery.watermark < 0)
      return { kind: 'malformed' };
    return { kind: 'delivery', senderPsid: ev.sender.id, recipientPageId: ev.recipient.id, mids, watermarkMs: ev.delivery.watermark };
  }
  if (plain(ev.read)) {
    // read بلا mids: watermark يعني «كل ما قبله» ولا يمكن ربطه برسالة محددة بلا
    // مسح سجل كامل — غير مدعوم صراحةً في هذه الشريحة بدل تخمين الارتباط
    if (!Number.isSafeInteger(ev.read.watermark) || ev.read.watermark < 0) return { kind: 'malformed' };
    return { kind: 'unsupported', reason: 'read-watermark-unsupported' };
  }
  return { kind: 'unsupported', reason: 'unsupported-event' };
}
