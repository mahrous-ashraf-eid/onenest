// Exploratory Wuilt webhook-envelope mapping. Fixture scope: validates the
// documented envelope shape and normalizes event identity; per-event payload
// schemas are NOT yet fully documented, so payload parsing is fail-closed and
// nothing here trusts authenticity (no signature verification exists yet).
// metadata.timestamp is event emission time, never catalog snapshot time.
import { idempotencyKey } from './store-sync.mjs';
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const EVENTS = new Set([
  'PRODUCT_CREATED', 'PRODUCT_UPDATED', 'PRODUCT_DELETED',
  'ORDER_PLACED', 'ORDER_UPDATED', 'ORDER_CANCELED',
  'CUSTOMER_CREATED', 'CUSTOMER_UPDATED', 'SHIPMENT_UPDATED',
]);
const result = (state, extra = {}) => ({ state, ...extra });

export function normalizeWuiltEvent(raw) {
  if (!plain(raw) || typeof raw.event !== 'string' || !EVENTS.has(raw.event))
    return result('invalid', { reason: 'bad-event' });
  if (!plain(raw.metadata) || typeof raw.metadata.storeId !== 'string' || raw.metadata.storeId.length > 200
      || typeof raw.metadata.timestamp !== 'string' || Number.isNaN(Date.parse(raw.metadata.timestamp)))
    return result('invalid', { reason: 'bad-metadata' });
  if (!plain(raw.payload)) return result('invalid', { reason: 'bad-payload' });
  // Event identity: prefer a payload id when the event family documents one.
  const eventId = typeof raw.payload.id === 'string' ? raw.payload.id
    : typeof raw.payload.orderId === 'string' ? raw.payload.orderId : null;
  if (!eventId) return result('invalid', { reason: 'unidentified-payload' });
  const key = idempotencyKey({ platform: 'wuilt', storeId: raw.metadata.storeId, eventType: raw.event, eventId });
  if (key.state !== 'ok') return result('invalid', { reason: key.reason });
  return result('ok', {
    event: {
      platform: 'wuilt', eventType: raw.event, storeId: raw.metadata.storeId,
      eventId, idempotencyKey: key.key,
      emittedAt: new Date(raw.metadata.timestamp).toISOString(),
      apiVersion: typeof raw.metadata.apiVersion === 'string' ? raw.metadata.apiVersion : null,
      authenticated: false, // no signature verification exists yet
      payload: raw.payload,
    },
  });
}
