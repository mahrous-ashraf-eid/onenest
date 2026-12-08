// عامل نشر محلي (P4): هوية عملية دائمة (097) قبل أي نداء مزوّد — الإعادة بعد
// النجاح لا تنادي المزوّد إطلاقًا؛ استئناف pending يعيد استخدام الحاوية المعروفة؛
// الانهيار الغامض (قبل تسجيل الحاوية أو أثناء النشر) يتحول reconciling ولا يعيد
// النشر أبدًا. بوابة + ادعاء حجز (سياج تزامن) ثم فحص حدّ المزوّد ثم إعادة بوابة
// ثم حاوية→حالة→نشر. لا قفل SQL عبر الشبكة؛ sendAuthorized=false دائمًا.
export async function publishLocalContent({ query, grantId, grantRevision, reservationId, igUserId, imageUrl, caption, client }) {
  // An adapter can throw after an external action. Reuse the existing unknown
  // recovery path, never infer rejection/no charge from an exception.
  const providerCall = async (phase, call) => {
    try {
      const r = await call();
      if (!r || typeof r !== 'object' || Array.isArray(r)) return { state: 'unknown' };
      const states = { quota: ['known','rejected','unknown'], create: ['accepted','rejected','unknown'], status: ['ready','pending','expired','error','rejected','unknown'], publish: ['accepted','rejected','unknown'] };
      if (!states[phase].includes(r.state)) return { state: 'unknown' };
      if (phase === 'quota' && r.state === 'known' && (!Number.isSafeInteger(r.quotaUsage) || r.quotaUsage < 0 || !Number.isSafeInteger(r.quotaTotal) || r.quotaTotal <= 0)) return { state: 'unknown' };
      const acceptedId = phase === 'create' ? r.containerId : r.publishId;
      if (r.state === 'accepted' && (typeof acceptedId !== 'string' || acceptedId.length < 1 || acceptedId.length > 200 || /[\s\x00-\x1f]/u.test(acceptedId))) return { state: 'unknown' };
      return r;
    } catch { return { state: 'unknown' }; }
  };
  // هوية العملية أولًا: صف دائم يحمل الحالة عبر الانهيارات
  const op = await query('select publish_op_begin($1,$2,$3,$4) as r', [reservationId, igUserId, imageUrl, caption]);
  if (op?.error) return { dispatched: false, stage: 'begin', error: op.error, sendAuthorized: false, localFixture: true };
  // الحالات الانتهائية قبل أي بوابة: الإعادة بعد النجاح لا تنادي ولا تُخطئ
  if (op.state === 'published')
    return { dispatched: true, outcome: 'replay', publishId: op.publishId, containerId: op.containerId, sendAuthorized: false, localFixture: true };
  if (op.state === 'reconciling')
    return { dispatched: false, stage: 'reconciling', reason: op.reconcileReason, containerId: op.containerId, sendAuthorized: false, localFixture: true };

  const gate1 = await query('select publish_gate_local($1,$2,$3,$4) as r', [grantId, grantRevision, reservationId, true]);
  if (!gate1?.eligible)
    return { dispatched: false, stage: 'gate', reasons: gate1?.reasons ?? ['gate-unavailable'], sendAuthorized: false, localFixture: true };

  // بعد كسب سياج الادعاء: الصف الموجود بلا إدراج منا = بقايا تشغيل سابق (انهيار)
  if (op.state === 'dispatching' && !op.inserted) {
    // انهيار قبل تسجيل الحاوية: الإنشاء قد يكون حدث لدى المزوّد — غامض، لا إعادة
    await query('select publish_op_transition($1,$2,$3,$4,$5,$6) as r', [op.id, 'dispatching', 'reconciling', null, null, 'crash-before-container-recorded']);
    await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [reservationId, null, 'unknown', null, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'reconciling', reason: 'crash-before-container-recorded', sendAuthorized: false, localFixture: true };
  }
  if (op.state === 'publishing') {
    // انهيار أثناء النشر: النشر قد يكون نفَّذ — غامض، لا إعادة نشر
    await query('select publish_op_transition($1,$2,$3,$4,$5,$6) as r', [op.id, 'publishing', 'reconciling', null, null, 'crash-during-publish']);
    await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [reservationId, null, 'unknown', null, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'reconciling', reason: 'crash-during-publish', containerId: op.containerId, sendAuthorized: false, localFixture: true };
  }
  const resume = op.state === 'container-created' && op.containerId;

  const limit = await providerCall('quota', () => client.checkPublishingLimit({ igUserId }));
  if (limit.state === 'unknown')
    return { dispatched: false, stage: 'quota', quota: 'unknown', sendAuthorized: false, localFixture: true };
  if (limit.state === 'rejected' || (limit.state === 'known' && limit.quotaUsage >= limit.quotaTotal)) {
    await query('select release_publish_claim($1) as r', [reservationId]);
    const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
      [reservationId, 'settle:publish:' + reservationId + ':noexec', 'no-charge', 0, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'quota', quota: limit.state === 'rejected' ? 'rejected' : 'exhausted', settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
  }

  const gate2 = await query('select publish_gate_local($1,$2,$3,$4) as r', [grantId, grantRevision, reservationId, false]);
  if (!gate2?.eligible) {
    await query('select release_publish_claim($1) as r', [reservationId]);
    return { dispatched: false, stage: 're-gate', reasons: gate2?.reasons ?? ['gate-unavailable'], sendAuthorized: false, localFixture: true };
  }

  let containerId = resume ? op.containerId : null;
  if (!resume) {
    const created = await providerCall('create', () => client.createContainer({ igUserId, imageUrl, caption }));
    if (created.state === 'unknown') {
      // غامض: الحاوية قد تكون أُنشئت بلا معرّف مسجل — تسوية لا إعادة
      await query('select publish_op_transition($1,$2,$3,$4,$5,$6) as r', [op.id, 'dispatching', 'reconciling', null, null, 'create-outcome-unknown']);
      const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [reservationId, null, 'unknown', null, gate1.currency, gate1.scale]);
      return { dispatched: false, stage: 'create-container', outcome: 'unknown', settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
    }
    if (created.state === 'rejected') {
      await query('select release_publish_claim($1) as r', [reservationId]);
      const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
        [reservationId, 'settle:publish:' + reservationId + ':create-rejected', 'no-charge', 0, gate1.currency, gate1.scale]);
      return { dispatched: false, stage: 'create-container', outcome: 'rejected', providerCode: created.providerCode, settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
    }
    containerId = created.containerId;
    const mark = await query('select publish_op_transition($1,$2,$3,$4) as r', [op.id, 'dispatching', 'container-created', containerId]);
    if (!mark || mark.error || mark.state !== 'container-created') return { dispatched: false, stage: 'mark-container', error: mark?.error || 'record-unverified', sendAuthorized: false, localFixture: true };
  }

  const status = await providerCall('status', () => client.getContainerStatus({ containerId }));
  if (status.state === 'unknown') {
    await query('select publish_op_transition($1,$2,$3,$4,$5,$6) as r', [op.id, 'container-created', 'reconciling', null, null, 'status-unknown']);
    const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [reservationId, null, 'unknown', null, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'container-status', containerId, outcome: 'unknown', settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
  }
  if (status.state === 'rejected' || status.state === 'expired' || status.state === 'error') {
    await query('select release_publish_claim($1) as r', [reservationId]);
    const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
      [reservationId, 'settle:publish:' + reservationId + ':container-' + status.state, 'no-charge', 0, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'container-status', containerId, outcome: status.state, settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
  }
  if (status.state === 'pending') {
    // خروج آمن (لا شيء في flight): السياج يُحرَّر والاستئناف التالي يعيد استخدام الحاوية
    await query('select release_publish_claim($1) as r', [reservationId]);
    return { dispatched: false, stage: 'container-pending', containerId, containerStatus: status.containerStatus, sendAuthorized: false, localFixture: true };
  }

  // Container creation/status may take time. Revocation committed during those
  // calls must stop the separate publish effect. No lock spans provider IO.
  const finalGate = await query('select publish_gate_local($1,$2,$3,$4) as r', [grantId, grantRevision, reservationId, false]);
  if (!finalGate?.eligible) {
    await query('select release_publish_claim($1) as r', [reservationId]);
    return { dispatched: false, stage: 'pre-publish-gate', reasons: finalGate?.reasons ?? ['gate-unavailable'], sendAuthorized: false, localFixture: true };
  }
  const pub = await query('select publish_op_transition($1,$2,$3) as r', [op.id, 'container-created', 'publishing']);
  if (!pub || pub.error || pub.state !== 'publishing') return { dispatched: false, stage: 'mark-publishing', error: pub?.error || 'record-unverified', sendAuthorized: false, localFixture: true };

  const published = await providerCall('publish', () => client.publishContainer({ igUserId, creationId: containerId }));
  if (published.state === 'unknown') {
    await query('select publish_op_transition($1,$2,$3,$4,$5,$6) as r', [op.id, 'publishing', 'reconciling', null, null, 'publish-outcome-unknown']);
    const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r', [reservationId, null, 'unknown', null, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'publish', containerId, outcome: 'unknown', settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
  }
  if (published.state === 'rejected') {
    await query('select release_publish_claim($1) as r', [reservationId]);
    const settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
      [reservationId, 'settle:publish:' + reservationId + ':publish-rejected', 'no-charge', 0, gate1.currency, gate1.scale]);
    return { dispatched: false, stage: 'publish', containerId, outcome: 'rejected', providerCode: published.providerCode, settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
  }
  const final = await query('select publish_op_transition($1,$2,$3,$4,$5) as r', [op.id, 'publishing', 'published', null, published.publishId]);
  // Provider acceptance is not a durable local completion. Keep the claim and
  // reservation when recording fails so recovery cannot treat this as retryable.
  if (!final || final.error || final.state !== 'published')
    return { dispatched: false, stage: 'record-published', outcome: 'unknown', error: final?.error || 'record-unverified', sendAuthorized: false, localFixture: true };
  await query('select release_publish_claim($1) as r', [reservationId]);
  // نشر مقبول: لا دليل فوترة في التمرين — الحجز يبقى محتجزًا حتى تسوية موثوقة
  return { dispatched: true, publishId: published.publishId, containerId, sendAuthorized: false, localFixture: true };
}
