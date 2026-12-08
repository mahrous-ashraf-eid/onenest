// عامل إرسال محلي (P3، شريحة 128): تسلسل بوابة → استئجار → إعادة بوابة → نداء
// المزوّد → تسجيل → تسوية، كل خطوة في معاملة مستقلة — لا قفل SQL عبر الشبكة
// إطلاقًا. السلطة والميزانية تُفحصان عند الإرسال لا عند الإدراج فقط: البوابة
// تمر قبل الاستئجار ومرة أخرى بعده وقبل النداء مباشرة؛ فشل الإعادة يلغي
// (الاستئجار المفتوح يصبح unknown، لا «فك إرسال») ولا ينادى المزوّد أبدًا.
// كل الدوال هنا صاحب-جلسة (تمرين محلي موسوم): هذا إثبات عقد، وليس جاهزية عامل
// حقيقي — العامل الحي يحتاج هوية خدمة ضيقة النطاق (docs/dispatch-readiness.md).
// sendAuthorized يبقى false في كل المخرجات.
//
// query: دالة تنفذ استعلام jsonb واحدًا في سياق مالك خاص به وتعيد الصف الأول
//   (في الاختبارات: withCtx(pools.appPool, ownerCtx, ...)).
// sendFn: نداء المزوّد المحقون ({destination,text,callbackId}) => نتيجة عميل
//   السلك {state:'accepted',providerMessageId} | {state:'rejected',providerCode}
//   | {state:'unknown'}. لا يُستدعى إلا بعد اجتياز البوابتين.
export async function dispatchLocalOperation({ query, operationId, sendFn }) {
  const info = await query('select dispatch_info_local($1) as r', [operationId]);
  if (info?.error) return { dispatched: false, stage: 'info', error: info.error, sendAuthorized: false, localFixture: true };

  const gate1 = await query('select dispatch_gate_local($1) as r', [operationId]);
  if (!gate1?.eligible)
    return { dispatched: false, stage: 'gate', reasons: gate1?.reasons ?? ['gate-unavailable'], sendAuthorized: false, localFixture: true };

  const claim = await query('select claim_outbound_local($1) as r', [info.outboundId]);
  if (!claim?.claimed)
    return { dispatched: false, stage: 'claim', state: claim?.state ?? null, error: claim?.error ?? null, sendAuthorized: false, localFixture: true };

  // إعادة الفحص بعد الاستئجار وقبل النداء برمز الاستئجار نفسه: إلغاء المنحة/
  // تغيّر مراجعتها/انتهاء النافذة أثناء الانتظار يوقف هنا — لا نداء للمزوّد
  // إطلاقًا في هذا المسار.
  const gate2 = await query('select dispatch_gate_local($1,$2) as r', [operationId, claim.leaseToken]);
  if (!gate2?.eligible) {
    const cancel = await query('select cancel_outbound($1) as r', [info.outboundId]);
    return { dispatched: false, stage: 're-gate', reasons: gate2?.reasons ?? ['gate-unavailable'], cancelState: cancel?.state ?? null, sendAuthorized: false, localFixture: true };
  }

  let outcome;
  try {
    outcome = await sendFn({ destination: info.destination, text: info.text, callbackId: info.operationKey });
  } catch {
    // The adapter may throw after the provider accepted. Never infer no-send or
    // release the reservation from an exception, and never retry automatically.
    outcome = { state: 'unknown' };
  }
  let state = outcome?.state === 'accepted' || outcome?.state === 'rejected' ? outcome.state : 'unknown';
  // Adapter acceptance without a safe opaque ID is ambiguous, not no-send.
  if (state === 'accepted' && (typeof outcome.providerMessageId !== 'string' || outcome.providerMessageId.length < 1 || outcome.providerMessageId.length > 200 || /[\s\x00-\x1f\x7f]/u.test(outcome.providerMessageId))) state = 'unknown';

  const recoverRecord = async () => {
    // Read only. A lost write acknowledgement can follow a committed acceptance.
    // Match its exact ID; never promote evidence-only IDs or settle from this path.
    try {
      const current = await query('select outbound_recovery_local($1) as r', [info.outboundId]);
      if (state === 'accepted' && current?.state === 'accepted' && current.acceptedMessageId === outcome.providerMessageId)
        return { dispatched: true, stage: 'record-recovered', outcome: 'accepted', outboundState: 'accepted', persistenceVerified: true, retrySafe: false, settled: null, sendAuthorized: false, localFixture: true };
    } catch { /* Read unavailable remains unknown, never no-send. */ }
    return { dispatched: true, stage: 'record', outcome: 'unknown', persistenceVerified: false, retrySafe: false, error: 'record-unverified', sendAuthorized: false, localFixture: true };
  };
  let recorded;
  try {
    recorded = await query('select record_outbound_local($1,$2,$3,$4,$5) as r',
      [info.outboundId, claim.leaseToken, claim.generation, state, state === 'accepted' ? outcome.providerMessageId : null]);
  } catch {
    return recoverRecord();
  }
  // Lease expiry during network IO conservatively persists unknown. Honor that
  // downgrade instead of reporting that the already-called adapter never ran.
  if (!recorded?.error && recorded?.state === 'unknown') state = 'unknown';
  if (!recorded || recorded.error || recorded.state !== state) return recoverRecord();

  let settled = null;
  try {
  if (state === 'rejected') {
    // رفض المزوّد 4xx دليل موثوق أن العملية لم تنفذ ولم تُحاسَب: تحرير بلا كلفة.
    settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
      [info.reservationId, 'settle:' + info.operationKey + ':rejected', 'no-charge', 0, info.currency, info.scale]);
  } else if (state === 'unknown') {
    // المجهول يحتفظ بالحجز: انقطاع النقل ليس براءة من الفوترة ولا إثباتها.
    settled = await query('select settle_local_cost($1,$2,$3,$4,$5,$6) as r',
      [info.reservationId, null, 'unknown', null, info.currency, info.scale]);
  }
  } catch {
    return { dispatched: true, stage: 'settlement', outcome: state, outboundState: recorded.state, settlementVerified: false, retrySafe: false, error: 'settlement-unverified', sendAuthorized: false, localFixture: true };
  }
  if (state !== 'accepted' && (!settled || settled.error || settled.state !== (state === 'rejected' ? 'released' : 'held')))
    return { dispatched: true, stage: 'settlement', outcome: state, outboundState: recorded.state, settlementVerified: false, retrySafe: false, error: 'settlement-unverified', sendAuthorized: false, localFixture: true };
  // accepted: لا دليل فوترة في التمرين — الحجز يبقى محتجزًا حتى تسوية موثوقة.

  return { dispatched: true, outcome: state, outboundState: recorded.state, settled: settled?.state ?? null, sendAuthorized: false, localFixture: true };
}
