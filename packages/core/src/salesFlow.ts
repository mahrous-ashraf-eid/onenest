/** تدفق قفل أوردر الكاش عند الاستلام — خطوات المحادثة كحالات قابلة للاختبار. */
export interface OrderDraft {
  items: { productId: string; variant?: string; qty: number; unitPrice: number }[];
  customerName?: string; phone?: string; governorate?: string; address?: string;
}
export function missingFields(d: OrderDraft): string[] {
  const missing: string[] = [];
  if (d.items.length === 0) missing.push('items');
  if (!d.customerName?.trim()) missing.push('customerName');
  if (!/^01[0-9]{9}$/.test(d.phone ?? '')) missing.push('phone');
  if (!d.governorate?.trim()) missing.push('governorate');
  if (!d.address?.trim() || d.address.trim().length < 10) missing.push('address');
  return missing;
}
export function isComplete(d: OrderDraft): boolean { return missingFields(d).length === 0; }
export function total(d: OrderDraft, shipping: number): number {
  return d.items.reduce((s, i) => s + i.unitPrice * i.qty, 0) + shipping;
}
/** الأوردر مش بيتأكد غير بموافقة صريحة من العميل. */
export function canConfirm(d: OrderDraft, customerApproved: boolean): boolean {
  return customerApproved && isComplete(d);
}
