import { createHmac, createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const b32encode = (buf) => { let bits = 0, v = 0, out = ''; for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; };
export const b32decode = (s) => { let bits = 0, v = 0; const out = []; for (const ch of s.replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(ch); if (i < 0) throw new Error('bad base32'); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
export const newSecret = () => b32encode(randomBytes(20));
export const hotp = (secretB32, counter) => {
  const key = b32decode(secretB32); const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(msg).digest(); const o = h[19] & 15;
  return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000).padStart(6, '0');
};
// returns the matched step (so the caller can refuse replays) or null
export const checkTotp = (secretB32, code, { now = Date.now(), lastStep = 0, window = 1 } = {}) => {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000);
  for (let d = -window; d <= window; d++) {
    const s = step + d; if (s <= lastStep) continue;
    const a = Buffer.from(hotp(secretB32, s)), b = Buffer.from(code);
    if (timingSafeEqual(a, b)) return s;
  }
  return null;
};
const encKey = () => {
  const k = process.env.MFA_ENC_KEY;
  if (k) { if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error('MFA_ENC_KEY must be 64 hex chars'); return Buffer.from(k, 'hex'); }
  if (process.env.NODE_ENV === 'production') throw new Error('MFA_ENC_KEY مطلوب في الإنتاج');
  return createHash('sha256').update('onenest-local-dev-mfa-key').digest();
};
export const sealSecret = (s) => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', encKey(), iv); const ct = Buffer.concat([c.update(s, 'utf8'), c.final()]); return [iv, c.getAuthTag(), ct].map((x) => x.toString('base64')).join('.'); };
export const openSecret = (t) => { const [iv, tag, ct] = t.split('.').map((x) => Buffer.from(x, 'base64')); const d = createDecipheriv('aes-256-gcm', encKey(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(ct), d.final()]).toString('utf8'); };
