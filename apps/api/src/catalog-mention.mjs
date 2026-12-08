// Deterministic matching only. No variant attributes inferred from price or order.
// titleCount is computed over ALL active tenant rows before any display limit.
export function catalogMention(message, catalog = []) {
  const matches = catalog.filter(p => typeof p.title === 'string' && p.title.length > 0 && String(message).includes(p.title));
  const ambiguous = matches.length > 1 || matches.some(p => Number(p.titleCount || 1) > 1);
  return {ambiguous, product: !ambiguous && matches.length === 1 ? matches[0] : null};
}
export const CATALOG_CLARIFICATION = 'الاسم المذكور يطابق أكتر من منتج أو خدمة. محتاجين اسم مميز من التاجر عشان نحدد المقصود، ومش هنختار أو نثبت طلب بالاسم المشترك.';
