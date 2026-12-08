/** قواعد الرد على الكومنتات: مترتبة، أول قاعدة تنطبق هي اللي بتتنفذ. */
export interface CommentContext { text: string; isTopLevel: boolean; pageId: string; postId?: string; linkedProductId?: string; authorFirstName?: string; authorFullName?: string }
export interface CommentRule {
  id: string; tenantId: string; pageId: string | 'all';
  trigger: { kind: 'all' } | { kind: 'keywords'; keywords: string[] } | { kind: 'topLevelOnly' };
  publicReplies: string[]; privateMessage: string;
  delaySeconds: 0 | 30 | 60 | 120 | 300;
}
export function matches(rule: CommentRule, ctx: CommentContext): boolean {
  if (rule.pageId !== 'all' && rule.pageId !== ctx.pageId) return false;
  switch (rule.trigger.kind) {
    case 'all': return true;
    case 'topLevelOnly': return ctx.isTopLevel;
    case 'keywords': {
      const text = ctx.text.toLowerCase();
      return rule.trigger.keywords.some((k) => text.includes(k.toLowerCase()));
    }
  }
}
export function firstMatchingRule(rules: CommentRule[], ctx: CommentContext): CommentRule | null {
  return rules.find((r) => matches(r, ctx)) ?? null;
}
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
}
