import { describe, it, expect } from 'vitest';
import { canAccess, assertValidSections } from './roles.js';
describe('الأدوار والصلاحيات', () => {
  it('المالك يشوف كل حاجة', () => {
    expect(canAccess({ role: 'owner', sections: [] }, 'billing')).toBe(true);
  });
  it('العضو يشوف أقسامه بس', () => {
    const g = { role: 'member' as const, sections: ['inbox' as const, 'orders' as const] };
    expect(canAccess(g, 'inbox')).toBe(true);
    expect(canAccess(g, 'billing')).toBe(false);
    expect(canAccess(g, 'settings')).toBe(false);
  });
  it('قسم غير معروف يرفض', () => {
    expect(() => assertValidSections(['inbox', 'hack'])).toThrow();
  });
});
