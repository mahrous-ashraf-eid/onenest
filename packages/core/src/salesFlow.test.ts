import { describe, it, expect } from 'vitest';
import { missingFields, isComplete, canConfirm, total, type OrderDraft } from './salesFlow.js';

const full: OrderDraft = {
  items: [{ productId: 'p1', qty: 2, unitPrice: 350 }],
  customerName: 'عميل اختبار وهمي', phone: '01012345678', governorate: 'الغربية',
  address: 'شارع وهمي، عمارة 5، الدور التالت',
};
describe('تدفق الأوردر', () => {
  it('أوردر مكتمل البيانات', () => {
    expect(isComplete(full)).toBe(true);
    expect(total(full, 50)).toBe(750);
  });
  it('يرفض رقم موبايل مش مصري', () => {
    expect(missingFields({ ...full, phone: '12345' })).toContain('phone');
  });
  it('يطلب عنوان مفصل', () => {
    expect(missingFields({ ...full, address: 'المحلة' })).toContain('address');
  });
  it('ممنوع تأكيد أوردر من غير موافقة العميل', () => {
    expect(canConfirm(full, false)).toBe(false);
    expect(canConfirm(full, true)).toBe(true);
  });
});
