// Store-neutral sync contract. Pure functions: no HTTP, DB, tenant context or
// mutation authority. Inputs must come from a reviewed adapter per platform
// (Wuilt/Shopify/...); validation here is NOT account binding, authorization or
// pricing evidence. Money is integer minor units with explicit currency, never
// floats. Redacted shopper fields stay incomplete/unknown, never guessed.
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const idStr = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/\s/.test(v);
const intMinor = v => Number.isSafeInteger(v) && v >= 0 && v <= 1e12;
const CURRENCIES = new Set(['EGP', 'USD', 'EUR', 'SAR', 'AED']);
const result = (state, extra = {}) => ({ state, ...extra });

// A redacted or absent shopper field becomes {value:null, verified:false}.
// Adapters must pass exactly what the platform returned; null means redacted.
const shopperField = v => (typeof v === 'string' && v.trim() !== '' && v.length <= 500)
  ? { value: v, verified: false } : { value: null, verified: false };

export function normalizeProduct(raw) {
  if (!plain(raw) || !idStr(raw.id) || typeof raw.title !== 'string' || raw.title.trim() === '' || raw.title.length > 500)
    return result('invalid', { reason: 'bad-identity' });
  if (!intMinor(raw.priceMinor) || typeof raw.currency !== 'string' || !CURRENCIES.has(raw.currency))
    return result('invalid', { reason: 'bad-money' });
  if (!Number.isSafeInteger(raw.stock) || raw.stock < 0 || raw.stock > 1e9)
    return result('invalid', { reason: 'bad-stock' });
  if (typeof raw.updatedAt !== 'string' || Number.isNaN(Date.parse(raw.updatedAt)))
    return result('invalid', { reason: 'bad-timestamp' });
  return result('ok', {
    product: {
      storeProductId: raw.id, title: raw.title, priceMinor: raw.priceMinor,
      currency: raw.currency, stock: raw.stock, updatedAt: new Date(raw.updatedAt).toISOString(),
    },
  });
}

export function normalizeOrder(raw) {
  if (!plain(raw) || !idStr(raw.id) || !Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > 100)
    return result('invalid', { reason: 'bad-identity' });
  const lines = [];
  for (const l of raw.lines) {
    if (!plain(l) || !idStr(l.productId) || !Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > 1e6
        || !intMinor(l.unitPriceMinor)) return result('invalid', { reason: 'bad-line' });
    lines.push({ storeProductId: l.productId, qty: l.qty, unitPriceMinor: l.unitPriceMinor });
  }
  if (!intMinor(raw.totalMinor) || typeof raw.currency !== 'string' || !CURRENCIES.has(raw.currency))
    return result('invalid', { reason: 'bad-money' });
  const sum = lines.reduce((a, l) => a + l.unitPriceMinor * l.qty, 0);
  const customer = plain(raw.customer) ? {
    name: shopperField(raw.customer.name), phone: shopperField(raw.customer.phone),
    address: shopperField(raw.customer.address),
  } : { name: shopperField(null), phone: shopperField(null), address: shopperField(null) };
  const complete = Object.values(customer).every(f => f.value !== null);
  return result('ok', {
    order: {
      storeOrderId: raw.id, lines, totalMinor: raw.totalMinor, currency: raw.currency,
      linesSumMinor: sum, totalsMatch: sum <= raw.totalMinor, // shipping/fees may legitimately raise total
      customer, customerComplete: complete,
    },
  });
}

// Exact-repeat detection key for a platform event; stable across redelivery.
// Parts must not contain ':' so the delimited key is unambiguous.
export function idempotencyKey({ platform, storeId, eventType, eventId }) {
  for (const [k, v] of Object.entries({ platform, storeId, eventType, eventId }))
    if (!idStr(v) || v.includes(':')) return result('invalid', { reason: 'bad-' + k });
  return result('ok', { key: `${platform}:${storeId}:${eventType}:${eventId}` });
}

// Catalog conflict detection. Default policy is hold: a conflict is never
// silently resolved against locally recorded sales truth. Remote snapshots must
// carry freshness: opts.remoteSnapshotAt (ISO time the platform data was read)
// is required, and any remote item older than the local record's lastSyncedAt
// is stale — held, never applied.
export function diffCatalog(localProducts, remoteProducts, opts = {}) {
  if (!Array.isArray(localProducts) || !Array.isArray(remoteProducts)) return result('invalid', { reason: 'bad-input' });
  const snapshotAt = typeof opts.remoteSnapshotAt === 'string' ? Date.parse(opts.remoteSnapshotAt) : NaN;
  if (Number.isNaN(snapshotAt)) return result('invalid', { reason: 'bad-snapshot-time' });
  const local = new Map();
  for (const p of localProducts) {
    if (!plain(p) || !idStr(p.storeProductId) || typeof p.title !== 'string' || !p.title.trim() || p.title.length > 500
        || !intMinor(p.priceMinor) || !CURRENCIES.has(p.currency)
        || !Number.isSafeInteger(p.stock) || p.stock < 0 || p.stock > 1e9)
      return result('invalid', { reason: 'bad-local' });
    if (local.has(p.storeProductId)) return result('invalid', { reason: 'duplicate-local-id' });
    if (p.lastSyncedAt != null && (typeof p.lastSyncedAt !== 'string' || Number.isNaN(Date.parse(p.lastSyncedAt)))) return result('invalid', { reason: 'bad-local' });
    local.set(p.storeProductId, p);
  }
  const upserts = [], conflicts = [], missing = [], stale = [];
  const remoteIds = new Set();
  for (const rp of remoteProducts) {
    const n = normalizeProduct(rp);
    if (n.state !== 'ok') return result('invalid', { reason: 'bad-remote:' + n.reason });
    if (remoteIds.has(rp.id)) return result('invalid', { reason: 'duplicate-remote-id' });
    remoteIds.add(rp.id);
    if (Date.parse(n.product.updatedAt) > snapshotAt) return result('invalid', { reason: 'bad-remote:future-item' });
    const lp = local.get(rp.id);
    if (lp && lp.lastSyncedAt != null && Date.parse(n.product.updatedAt) < Date.parse(lp.lastSyncedAt)) {
      stale.push({ storeProductId: rp.id, remoteUpdatedAt: n.product.updatedAt, localSyncedAt: lp.lastSyncedAt, resolution: 'hold' });
      continue;
    }
    if (!lp) { upserts.push({ kind: 'new', product: n.product }); continue; }
    const changed = [];
    if (lp.priceMinor !== n.product.priceMinor || lp.currency !== n.product.currency) changed.push('price');
    if (lp.stock !== n.product.stock) changed.push('stock');
    if (lp.title !== n.product.title) changed.push('title');
    if (!changed.length) continue;
    // Price or stock disagreement between systems of record is a hold, not an overwrite.
    if (changed.includes('price') || changed.includes('stock'))
      conflicts.push({ storeProductId: rp.id, changed, local: { priceMinor: lp.priceMinor, currency: lp.currency, stock: lp.stock }, remote: { priceMinor: n.product.priceMinor, currency: n.product.currency, stock: n.product.stock }, resolution: 'hold' });
    else upserts.push({ kind: 'update', product: n.product, changed });
  }
  for (const [id] of local) if (!remoteIds.has(id)) missing.push({ storeProductId: id, resolution: 'hold' });
  return result('ok', { upserts, conflicts, missing, stale, remoteSnapshotAt: new Date(snapshotAt).toISOString(), conflictPolicy: 'hold' });
}
