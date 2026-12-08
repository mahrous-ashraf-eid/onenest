import{test}from'node:test';import assert from'node:assert/strict';import{draftCheck,executionClaimCheck}from'../src/providers/draft-guards.mjs';
test('receipt-free drafts reject completed execution claims, not future invitations',()=>{
for(const text of ['اتبعت لحضرتك على الخاص','بعتلك التفاصيل على الواتساب','أرسلت التفاصيل','تم إرسال رسالة','تم الدفع','تم تحصيل المبلغ','تم إنشاء الطلب','I sent you a DM','We have sent the details','Your message was sent','payment received','I placed your order','We created the order','تم\u200b إرسال رسالة']){assert.equal(executionClaimCheck(text),'draft_unverified_execution',text);assert.equal(draftCheck(text,{limit:1000}),'draft_unverified_execution',text);}
for(const text of ['تحب أشرحلك التفاصيل هنا؟','أقدر أساعدك تختار المناسب','راجع الملخص قبل تأكيد الطلب','تحب تطلب؟ محتاجين الاسم والعنوان وطريقة الدفع','هبعتلك التفاصيل','أبعتلك التفاصيل؟','تحب أبعتلك التفاصيل؟','ممكن نبعتلك التفاصيل','لسه مبعتش حاجة','لم يتم إرسال رسالة','لم أرسل رسالة','هل تم إرسال الرسالة؟','Have you sent the details?','I have not sent a message','Can I explain the details here?','Please review the summary before confirming.'])assert.equal(draftCheck(text,{limit:1000}),null,text);
assert.equal(draftCheck('',{limit:1000}),'draft_length');
});

test('prepared reply adapter rejects completed DM claim with synthetic transport only',async()=>{
const{PreparedResponsesProvider,AiAdapterError}=await import('../src/providers/responses-prepared.mjs');let calls=0;const provider=new PreparedResponsesProvider({apiKey:'synthetic-not-a-real-key',model:'synthetic',networkEnabled:true,transport:async()=>{calls++;return new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({text:'اتبعت لحضرتك التفاصيل على الخاص'})}]}]}))}});
await assert.rejects(provider.generateReply({customerMessage:'تفاصيل المنتج',products:[]}),e=>e instanceof AiAdapterError&&e.code==='draft_unverified_execution');assert.equal(calls,1);
});

test('reviewer corpus: natural negative controls pass and known misses remain explicitly unverified',async()=>{
const{readFile}=await import('node:fs/promises');const fixture=JSON.parse(await readFile(new URL('./fixtures/round206-reviewer-claims.json',import.meta.url),'utf8'));
for(const i of fixture.negativeControlIndices)assert.equal(executionClaimCheck(fixture.probes[i]),null,`negative control ${i}`);
for(const i of fixture.knownMissIndices)assert.equal(executionClaimCheck(fixture.probes[i]),null,`documented phrase-lint miss ${i}`);
// Negation in one sentence must not suppress a matched assertion in the next.
assert.equal(executionClaimCheck('I have not sent a message. We created the order.'),'draft_unverified_execution');
});

test('mixed negation and assertion never suppress later matched completion',async()=>{
const{readFile}=await import('node:fs/promises');const f=JSON.parse(await readFile(new URL('./fixtures/round208-reviewer-claims.json',import.meta.url),'utf8'));
for(const i of f.assertedIndices)assert.equal(executionClaimCheck(f.probes[i]),'draft_unverified_execution',`assertion ${i}`);
for(const i of [...f.negativeIndices,...f.knownMissIndices])assert.equal(executionClaimCheck(f.probes[i]),null,`negative or documented miss ${i}`);
assert.equal(executionClaimCheck('هل تم الدفع تم الإرسال'),'draft_unverified_execution');
assert.equal(executionClaimCheck('هل تم الدفع وتم الإرسال'),'draft_unverified_execution');
});
