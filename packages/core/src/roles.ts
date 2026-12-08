/** أدوار أعضاء البراند وصلاحيات الأقسام. */
export const SECTIONS = ['inbox', 'comments', 'orders', 'products', 'ads', 'calendar', 'assistant', 'automation', 'billing', 'settings'] as const;
export type Section = (typeof SECTIONS)[number];
export type Role = 'owner' | 'member';

export interface MemberGrant { role: Role; sections: Section[] }

export function canAccess(grant: MemberGrant, section: Section): boolean {
  if (grant.role === 'owner') return true;
  return grant.sections.includes(section);
}

export function assertValidSections(sections: string[]): asserts sections is Section[] {
  for (const s of sections) if (!SECTIONS.includes(s as Section)) throw new Error(`Unknown section: ${s}`);
}
