// Wire-only codec for a future WhatsApp Cloud API adapter. No HTTP, secrets, DB,
// route, scheduling or send authority. Inputs must come from a trusted worker,
// never directly from shopper content. Validation is NOT authorization or pricing.
// See docs/provider-requirements-2026-11-22.md for official evidence and gates.
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\s\x00-\x1f]/u.test(v);
const phone = v => typeof v === 'string' && /^\+[1-9]\d{6,14}$/.test(v);
const result = (state, extra = {}) => ({ state, ...extra });

// Clock and last inbound time must be derived from verified provider events.
// The 24h rule is content eligibility ONLY. No inference of opt-in, money, free
// tier, merchant authorization or provider entitlement is made by this function.
export function serviceWindow({ lastInboundAt, now }) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(lastInboundAt) || lastInboundAt < 0 || lastInboundAt > now)
    return { eligible: false, reason: 'unverified-window' };
  return now - lastInboundAt < 86400000
    ? { eligible: true, reason: 'within-window', expiresAt: lastInboundAt + 86400000 }
    : { eligible: false, reason: 'template-required' };
}

// A valid payload is not permission to send. Deliberately no token, endpoint or
// network helper exists here. Phone-only 1:1 text for now; BSUID/group/media are
// explicitly unsupported rather than guessed from a phone number field.
export function encodeServiceText({ recipient, text, callbackId }) {
  if (!phone(recipient)) throw new TypeError('unsupported-recipient');
  if (typeof text !== 'string' || !text.trim() || text.length > 4096 || text.includes('\0')) throw new TypeError('invalid-text');
  if (!identifier(callbackId)) throw new TypeError('invalid-callback-id');
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'text', text: { preview_url: false, body: text }, biz_opaque_callback_data: callbackId };
}

// A lost response, malformed 2xx or ambiguous failure needs reconciliation, not
// an automatic retry. Even a valid acceptance is NOT sent/delivered/read.
export function decodeAcceptance({ httpStatus, body, transportFailed = false }) {
  if (transportFailed || !Number.isInteger(httpStatus)) return result('unknown', { retrySafe: false });
  if (httpStatus >= 200 && httpStatus < 300 && plain(body) && body.messaging_product === 'whatsapp'
      && Array.isArray(body.messages) && body.messages.length === 1 && identifier(body.messages[0]?.id))
    return result('accepted', { providerMessageId: body.messages[0].id, retrySafe: false });
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && plain(body?.error) && Number.isInteger(body.error.code))
    return result('rejected', { providerCode: body.error.code, retrySafe: false });
  return result('unknown', { retrySafe: false });
}

// Only call after raw-body HMAC, account/channel binding, message and recipient
// lookup. This reducer cannot establish those facts. Keep raw events durably in
// the eventual worker. Unknown/contradictory input is held, never downgraded.
const rank = { accepted: 0, sent: 1, delivered: 2, read: 3 };
export function reduceReceipt(current, receipt, expected) {
  if (!plain(current) || !Object.hasOwn(rank,current.state) && current.state !== 'failed')
    return result('held', { reason: 'invalid-current-state', previousState: current?.state ?? null, ...(current?.conflict ? {conflict:true} : {}), ...(current?.state === 'held' ? { holdReason: current.holdReason ?? current.reason ?? 'held' } : {}) });
  if (!plain(receipt) || !plain(expected)
      || !identifier(expected.providerMessageId) || !phone(expected.recipient)
      || (current.providerMessageId != null && current.providerMessageId !== expected.providerMessageId)
      || receipt.id !== expected.providerMessageId || receipt.recipient_id !== expected.recipient.replace(/^\+/, '')
      || !['sent','delivered','read','failed'].includes(receipt.status)
      || typeof receipt.timestamp !== 'string' || !/^\d{1,12}$/.test(receipt.timestamp))
    return result('held', { reason: 'unmatched-or-unsupported-receipt', previousState: current?.state ?? null, ...(current?.conflict ? {conflict:true} : {}) });
  if (receipt.status === 'failed') {
    if (rank[current.state] >= 2) return { ...current, conflict: true };
    return result('failed', { providerMessageId: expected.providerMessageId, ...(current.conflict ? {conflict:true} : {}) });
  }
  // Delivery evidence can supersede a failed callback, but report the conflict.
  if (current.state === 'failed') return rank[receipt.status] >= 2
    ? result(receipt.status, { providerMessageId: expected.providerMessageId, conflict: true }) : { ...current, conflict: true };
  return result(rank[receipt.status] > rank[current.state] ? receipt.status : current.state, { providerMessageId: expected.providerMessageId, ...(current.conflict ? {conflict:true} : {}) });
}
