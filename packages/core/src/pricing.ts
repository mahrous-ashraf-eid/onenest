/** جدول أسعار النقط — بيانات قابلة للتعديل، مش قيم مثبتة في الكود. */
export interface PriceEntry { key: string; labelAr: string; points: number; free: boolean }

export const DEFAULT_PRICE_TABLE: PriceEntry[] = [
  { key: 'assistant_reply', labelAr: 'رد المساعد على رسالة', points: 0.15, free: false },
  { key: 'voice_transcription', labelAr: 'تفريغ فويس نوت', points: 0.15, free: false },
  { key: 'studio_stage', labelAr: 'مرحلة في تصميم الإعلانات', points: 12, free: false },
  { key: 'ad_image', labelAr: 'صورة إعلان', points: 4, free: false },
  { key: 'voice_over', labelAr: 'تعليق صوتي', points: 2, free: false },
  { key: 'campaign_step', labelAr: 'خطوة في حملة ذكية', points: 1, free: false },
  { key: 'creative_research', labelAr: 'بحث عن كريتفز أونلاين', points: 5, free: false },
  { key: 'caption', labelAr: 'كتابة كابشن', points: 0.2, free: false },
  { key: 'comment_reply', labelAr: 'رد تلقائي على كومنت', points: 0, free: true },
  { key: 'campaign_launch', labelAr: 'إطلاق حملة', points: 0, free: true },
  { key: 'post_publish', labelAr: 'نشر بوست', points: 0, free: true },
  { key: 'assistant_sandbox', labelAr: 'تجربة المساعد في وضع الاختبار', points: 0, free: true },
];

export function priceOf(key: string, table: PriceEntry[] = DEFAULT_PRICE_TABLE): PriceEntry {
  const entry = table.find((e) => e.key === key);
  if (!entry) throw new Error(`Unknown chargeable action: ${key}`);
  return entry;
}
