/** دفتر النقط: شحنات لها صلاحية، خصم FIFO من الأقرب انتهاءً، وعمليات غير قابلة للتكرار. */
export interface Batch { id: string; tenantId: string; points: number; remaining: number; expiresAt: Date; kind: 'trial' | 'topup' | 'adjustment' }
export interface LedgerEntry { id: string; tenantId: string; batchId: string; actionKey: string; points: number; at: Date; note?: string }

export class InsufficientBalance extends Error { constructor(public balance: number, public needed: number) { super('رصيد غير كافي'); } }

export class CreditsLedger {
  private batches: Batch[] = [];
  private entries: LedgerEntry[] = [];
  private seenDeductions = new Set<string>();

  constructor(private now: () => Date = () => new Date()) {}

  addBatch(batch: Omit<Batch, 'remaining'>): Batch {
    if (batch.points <= 0) throw new Error('Batch points must be positive');
    const full = { ...batch, remaining: batch.points };
    this.batches.push(full);
    return full;
  }

  balance(tenantId: string): number {
    const now = this.now();
    return this.batches
      .filter((b) => b.tenantId === tenantId && b.expiresAt > now)
      .reduce((sum, b) => sum + b.remaining, 0);
  }

  /** خصم FIFO. idempotencyKey يمنع تنفيذ نفس الخصم مرتين. */
  deduct(tenantId: string, actionKey: string, points: number, idempotencyKey: string, note?: string): LedgerEntry[] {
    if (points < 0) throw new Error('Cannot deduct negative points');
    if (this.seenDeductions.has(idempotencyKey)) return [];
    if (points === 0) { this.seenDeductions.add(idempotencyKey); return []; }
    const now = this.now();
    const available = this.batches
      .filter((b) => b.tenantId === tenantId && b.expiresAt > now && b.remaining > 0)
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
    const total = available.reduce((s, b) => s + b.remaining, 0);
    if (total < points) throw new InsufficientBalance(total, points);
    const made: LedgerEntry[] = [];
    let left = points;
    for (const batch of available) {
      if (left <= 0) break;
      const take = Math.min(batch.remaining, left);
      batch.remaining -= take;
      left -= take;
      const entry: LedgerEntry = {
        id: `${idempotencyKey}:${batch.id}`,
        tenantId, batchId: batch.id, actionKey, points: take, at: now, note,
      };
      this.entries.push(entry);
      made.push(entry);
    }
    this.seenDeductions.add(idempotencyKey);
    return made;
  }

  history(tenantId: string): LedgerEntry[] {
    return this.entries.filter((e) => e.tenantId === tenantId);
  }
}
