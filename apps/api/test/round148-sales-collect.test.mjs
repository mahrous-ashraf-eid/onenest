import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 148: التجميع متعدد الأدوار لحقول المسودة الناقصة — رسائل العميل اللاحقة
// تحدّث المسودة المفتوحة نفسها (لا مسودة جديدة)، والشحن/الإجمالي من جدول الخادم.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5554';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, u, tenantId, convId;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
  const s = await repo.signup({ email: 'collect@x.test', password: 'test-only-password', businessName: 'متجر التجميع' });
  tenantId = s.tenantId;
  u = await repo.userByToken(s.token);
  u._sessionHash = tokenHash(s.token); u.sigTenant = tenantId;
  u.tenantSig = await repo.issueTenantContext(s.token, tenantId);
});
after(async () => { await pools.stop(); });

test('الأدوار اللاحقة تملأ الحقول الناقصة في المسودة المفتوحة نفسها', async () => {
  await repo.addProduct(u, tenantId, { title: 'شنطة جلد', price: 100, stock: 5 });
  const c1 = await repo.simulateInbound(u, tenantId, { customerName: 'عميل التجميع', body: 'عايز شنطة جلد', eventId: 'col-ev-1' });
  convId = c1.conversationId;

  const t1 = await repo.salesAssist(u, tenantId, convId);
  assert.ok(t1.quote, 'مسودة انشأت من رسالة النية');
  const qid = t1.quote.id;
  assert.deepEqual([...t1.quote.missingFields].sort(), ['address_details', 'customer_name', 'governorate', 'payment_method', 'phone'], 'خمسة حقول ناقصة');
  assert.equal(t1.quote.shipping, null, 'لا شحن بلا محافظة');

  await repo.simulateInbound(u, tenantId, { customerName: 'عميل التجميع', body: 'رقمي 01012345678', eventId: 'col-ev-2', conversationId: convId });
  const t2 = await repo.salesAssist(u, tenantId, convId);
  assert.equal(t2.quote.id, qid, 'نفس المسودة المفتوحة تُحدَّث — لا مسودة جديدة');
  assert.ok(!t2.quote.missingFields.includes('phone'), 'الهاتف التُقط');
  assert.equal(t2.quote.collected, true, 'وسم التجميع');

  await repo.simulateInbound(u, tenantId, { customerName: 'عميل التجميع', body: 'الغربية شارع الجلاء عمارة 5 الدور التالت', eventId: 'col-ev-3', conversationId: convId });
  const t3 = await repo.salesAssist(u, tenantId, convId);
  assert.deepEqual([...t3.quote.missingFields].sort(), ['customer_name','payment_method'], 'اسم القناة لا يحل محل اسم العميل والدفع غير مفترض');
  assert.equal(t3.quote.shipping, 70, 'شحن الغربية من جدول الخادم');
  assert.equal(t3.quote.total, 170, 'الإجمالي = سعر القاعدة + الشحن');

  await repo.simulateInbound(u, tenantId, { customerName: 'عميل التجميع', body: 'اسمي محمود والدفع فودافون كاش', eventId: 'col-ev-4', conversationId: convId });
  await repo.salesAssist(u, tenantId, convId);
  const list = await repo.listSalesQuotes(u, tenantId, convId);
  const q = list.quotes.find((x) => x.id === qid);
  assert.deepEqual(q.missingFields, []);
  assert.equal(q.collected.customerName, 'محمود', 'الاسم التُقط');
  assert.equal(q.collected.paymentMethod, 'vodafone_cash', 'طريقة الدفع التُقطت');
  assert.equal(q.collected.governorate, 'الغربية');
  assert.equal(q.collected.phone, '01012345678');
  assert.equal(q.status, 'open', 'المسودة تبقى مفتوحة — الإنشاء عبر بواباته فقط');
});

test('complete first inquiry collected immediately, unknown payment stays missing and never defaults',async()=>{
const msg=await repo.simulateInbound(u,tenantId,{customerName:'اسم قناة ليس اسم الشحن',body:'عايز شنطة جلد اسمي محمود والدفع بيتكوين، رقمي 01012345678 الغربية شارع الجلاء عمارة 5',eventId:'col-combined-1'});
const a=await repo.salesAssist(u,tenantId,msg.conversationId);assert.equal(a.quote.collectedData.customerName,'محمود');assert.ok(a.quote.missingFields.includes('payment_method'));assert.equal(a.quote.collectedData.paymentMethod,undefined);assert.ok(!a.quote.missingFields.includes('phone'));assert.ok(!a.quote.missingFields.includes('address_details'));
});

test('explicit ambiguous name correction clears earlier candidate and asks clarification',async()=>{
const first=await repo.simulateInbound(u,tenantId,{customerName:'Display name not shipping identity',body:'عايز شنطة جلد اسمي محمود وليد، رقمي 01012345678 الغربية شارع الجلاء عمارة 5، الدفع كاش',eventId:'name-boundary-1'});const a=await repo.salesAssist(u,tenantId,first.conversationId);assert.equal(a.quote.collectedData.customerName,'محمود وليد');
for(const [i,body]of ['الاسم بتاع المنتج إيه؟','الاسم على الفاتورة أحمد'].entries()){await repo.simulateInbound(u,tenantId,{conversationId:first.conversationId,customerName:'Display',body,eventId:'name-reference-'+i});const kept=await repo.salesAssist(u,tenantId,first.conversationId);assert.equal(kept.quote.collectedData.customerName,'محمود وليد');assert.equal(kept.quote.collectedData.customerNameAmbiguous,undefined);}
await repo.simulateInbound(u,tenantId,{conversationId:first.conversationId,customerName:'Display',body:'اسمي محمود 01099998888 شارع 5',eventId:'name-boundary-2'});const b=await repo.salesAssist(u,tenantId,first.conversationId);assert.ok(b.quote.missingFields.includes('customer_name'));assert.equal(b.quote.collectedData.customerName,undefined);assert.equal(b.quote.collectedData.customerNameAmbiguous,true);assert.match(b.suggestion.text,/اسم صاحب الطلب/);
await repo.simulateInbound(u,tenantId,{conversationId:first.conversationId,customerName:'Display',body:'الاسم: محمد وائل\nرقمي 01099998888',eventId:'name-boundary-3'});const c=await repo.salesAssist(u,tenantId,first.conversationId);assert.equal(c.quote.collectedData.customerName,'محمد وائل');assert.equal(c.quote.collectedData.customerNameAmbiguous,undefined);
});

test('one next-step clarification: ambiguous name takes priority over disabled payment, empty policy works without selected method',async()=>{
await repo.merchantPaymentMethods(u,tenantId,{expectedRevision:0,methods:[]});const initial=await repo.simulateInbound(u,tenantId,{customerName:'Display',body:'عايز شنطة جلد والدفع إزاي',eventId:'clarity-empty-1'});const a=await repo.salesAssist(u,tenantId,initial.conversationId);assert.match(a.suggestion.text,/مش مطلوب منك تحويل أي مبلغ/);
await repo.simulateInbound(u,tenantId,{conversationId:initial.conversationId,customerName:'Display',body:'شنطة جلد بكام ومتاحة؟',eventId:'clarity-unrelated-price'});const price=await repo.salesAssist(u,tenantId,initial.conversationId);assert.ok(!price.suggestion.text.includes('مش مطلوب منك تحويل'));assert.match(price.suggestion.text,/100/);assert.ok(price.quote.missingFields.includes('payment_method'));
await repo.simulateInbound(u,tenantId,{conversationId:initial.conversationId,customerName:'Display',body:'اسمي محمود 01012345678 شارع 5، الدفع فودافون',eventId:'clarity-name-2'});const b=await repo.salesAssist(u,tenantId,initial.conversationId);assert.match(b.suggestion.text,/اسم صاحب الطلب/);assert.ok(!b.suggestion.text.includes('طريقة دفع'));assert.ok(b.quote.missingFields.includes('customer_name')&&b.quote.missingFields.includes('payment_method'));
});
