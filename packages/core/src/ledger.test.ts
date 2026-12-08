import { describe, it, expect } from 'vitest';
import { CreditsLedger, InsufficientBalance } from './ledger.js';
import { priceOf } from './pricing.js';

const T = 'tenant-1';
const at = (d: string) => new Date(d);
const b = (id: string, points: number, expiresAt: string) => ({ id, tenantId: T, points, expiresAt: at(expiresAt), kind: 'topup' as const });

describe('دفتر النقط', () => {
  it('يخصم من الشحنة الأقرب انتهاءً أولاً', () => {
    const l = new CreditsLedger(() => at('2026-01-10'));
    l.addBatch(b('late', 100, '2026-02-01'));
    l.addBatch(b('early', 50, '2026-01-20'));
    l.deduct(T, 'studio_stage', 60, 'd1');
    expect(l.balance(T)).toBe(90);
    const hist = l.history(T);
    expect(hist[0].batchId).toBe('early');
    expect(hist[0].points).toBe(50);
    expect(hist[1].batchId).toBe('late');
    expect(hist[1].points).toBe(10);
  });
  it('يتجاهل الشحنات المنتهية', () => {
    const l = new CreditsLedger(() => at('2026-02-01'));
    l.addBatch(b('expired', 100, '2026-01-01'));
    expect(l.balance(T)).toBe(0);
    expect(() => l.deduct(T, 'caption', 0.2, 'd2')).toThrow(InsufficientBalance);
  });
  it('نفس مفتاح عدم التكرار ما يخصمش مرتين', () => {
    const l = new CreditsLedger(() => at('2026-01-10'));
    l.addBatch(b('x', 100, '2026-02-01'));
    l.deduct(T, 'ad_image', 4, 'same-key');
    l.deduct(T, 'ad_image', 4, 'same-key');
    expect(l.balance(T)).toBe(96);
  });
  it('الرصيد معزول لكل براند', () => {
    const l = new CreditsLedger(() => at('2026-01-10'));
    l.addBatch(b('mine', 100, '2026-02-01'));
    l.addBatch({ id: 'theirs', tenantId: 'tenant-2', points: 500, expiresAt: at('2026-02-01'), kind: 'topup' });
    expect(l.balance(T)).toBe(100);
    expect(l.balance('tenant-2')).toBe(500);
  });
  it('يرفض خصم أكبر من الرصيد ولا يخصم شيئاً', () => {
    const l = new CreditsLedger(() => at('2026-01-10'));
    l.addBatch(b('small', 10, '2026-02-01'));
    expect(() => l.deduct(T, 'studio_stage', 12, 'd5')).toThrow(InsufficientBalance);
    expect(l.balance(T)).toBe(10);
  });
});
describe('جدول الأسعار', () => {
  it('أسعار مرجعية مؤكدة من التحليل', () => {
    expect(priceOf('assistant_reply').points).toBe(0.15);
    expect(priceOf('studio_stage').points).toBe(12);
    expect(priceOf('caption').points).toBe(0.2);
    expect(priceOf('assistant_sandbox').free).toBe(true);
  });
  it('مفتاح غير معروف يرمي خطأ', () => {
    expect(() => priceOf('nonsense')).toThrow();
  });
});
