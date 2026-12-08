import { describe, it, expect } from 'vitest';
import { matches, firstMatchingRule, renderTemplate, type CommentRule } from './commentRules.js';

const base = { id: 'r1', tenantId: 't', pageId: 'all' as const, publicReplies: [], privateMessage: '', delaySeconds: 0 as const };
const kwRule: CommentRule = { ...base, id: 'kw', trigger: { kind: 'keywords', keywords: ['بكام', 'السعر'] } };
const allRule: CommentRule = { ...base, id: 'all', trigger: { kind: 'all' } };
const topRule: CommentRule = { ...base, id: 'top', trigger: { kind: 'topLevelOnly' } };

describe('قواعد الكومنتات', () => {
  it('قاعدة الكلمات تمسك سؤال السعر', () => {
    expect(matches(kwRule, { text: 'بكام ده؟', isTopLevel: true, pageId: 'p1' })).toBe(true);
    expect(matches(kwRule, { text: 'تحفة أوي', isTopLevel: true, pageId: 'p1' })).toBe(false);
  });
  it('أول قاعدة تنطبق هي اللي بتكسب', () => {
    const ctx = { text: 'بكام', isTopLevel: true, pageId: 'p1' };
    expect(firstMatchingRule([kwRule, allRule], ctx)?.id).toBe('kw');
    expect(firstMatchingRule([allRule, kwRule], ctx)?.id).toBe('all');
  });
  it('قاعدة صفحة معينة ما تشتغلش على صفحة تانية', () => {
    const scoped = { ...allRule, pageId: 'p1' };
    expect(matches(scoped, { text: 'hi', isTopLevel: true, pageId: 'p2' })).toBe(false);
  });
  it('الكومنتات الأساسية بس', () => {
    expect(matches(topRule, { text: 'x', isTopLevel: false, pageId: 'p1' })).toBe(false);
  });
  it('قوالب الردود بتتعوض', () => {
    expect(renderTemplate('أهلاً يا {first_name}، {product} سعره {price}', { first_name: 'عميل تجريبي', product: 'تيشيرت', price: '350' }))
      .toBe('أهلاً يا عميل تجريبي، تيشيرت سعره 350');
  });
});
