import{fixtureDatabaseDir}from'./fixture-database.mjs';
// الجولة 141 (مصالحة الرحلات): تعليمة التاجر تصل توليد المحتوى (كابشن + خطة
// أسبوعية) عبر واجهة المزود — سابقًا كان المساران يمرّران الاسم والسعر فقط بينما
// موجّه «نبيه» الطبقي لا يؤثر في المحتوى. الـ mock يختار قالبًا حتميًا معلنًا
// بكلمات التعليمة (فصحى/قصير) ويوسم instructionApplied؛ التعليمة لا تعبر
// مستأجرًا لآخر أبدًا. يبقى كل شيء mock موسومًا — لا استدلال حي ولا إرسال.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.PG_PORT = '5546';
process.env.PG_DATA_DIR = fixtureDatabaseDir();

const { bootDb } = await import('../src/db.mjs');
const { Repo, tokenHash } = await import('../src/repo.mjs');

let pools, repo, n = 0;

before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  repo = new Repo(pools);
});
after(async () => { await pools.stop(); });

async function ownerUser(prefix = 'ctx') {
  const s = await repo.signup({ email: `${prefix}${++n}@x.test`, password: 'test-only-password', businessName: `نشاط ${n}` });
  const user = await repo.userByToken(s.token);
  user._sessionHash = tokenHash(s.token); user.sigTenant = s.tenantId;
  user.tenantSig = await repo.issueTenantContext(s.token, s.tenantId);
  return { s, user };
}

test('الكابشن يتبع تعليمة التاجر (قالب فصحى) ولا يتسرب بين المستأجرين', async () => {
  const { s, user } = await ownerUser();
  const up = await repo.updatePrompts(user, s.tenantId, { merchantInstruction: 'اكتب بالفصحى دائمًا وبنبرة رسمية' });
  assert.equal(up.merchantInstruction.includes('فصحى'), true);

  const withIns = await repo.generateCaption(user, s.tenantId, { productTitle: 'شماغ فاخر', price: 250, idempotencyKey: 'r141-cap-1' });
  assert.equal(withIns.caption.mock, true);
  assert.equal(withIns.caption.instructionApplied, true);
  assert.ok(withIns.caption.text.includes('يُرجى مراسلتنا'), 'قالب الفصحى المعلن: ' + withIns.caption.text);

  // مستأجر آخر بلا تعليمة: القالب الافتراضي — لا تسريب للتعليمة عبر المزود
  const other = await ownerUser('oth');
  const plain = await repo.generateCaption(other.user, other.s.tenantId, { productTitle: 'شماغ فاخر', price: 250, idempotencyKey: 'r141-cap-2' });
  assert.equal(plain.caption.instructionApplied, false);
  assert.ok(plain.caption.text.includes('راسلنا'), 'القالب الافتراضي: ' + plain.caption.text);
  assert.ok(!plain.caption.text.includes('يُرجى'), 'لا تسريب لتعليمة مستأجر آخر');
});

test('الخطة الأسبوعية تتبع تعليمة التاجر (قالب قصير) في كل الأيام', async () => {
  const { s, user } = await ownerUser('pln');
  await repo.updatePrompts(user, s.tenantId, { merchantInstruction: 'خليه قصير جدًا' });
  await repo.addProduct(user, s.tenantId, { title: 'عطر شرقي', price: 400, stock: 5 });

  const plan = await repo.generatePlan(user, s.tenantId, { weekStart: (((d)=>(d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7)),d.toISOString().slice(0,10)))(new Date())), idempotencyKey: 'r141-plan-1' });
  assert.ok(plan.items && plan.items.length === 7, JSON.stringify(plan).slice(0, 200));
  for (const it of plan.items)
    assert.ok(it.caption.includes('كاش عند الاستلام.') && !it.caption.includes('للطلب راسلنا'),
      'قالب قصير في كل يوم: ' + it.caption);
});

test('بلا تعليمة تبقى القوالب الافتراضية في الخطة (سلوك ما قبل الجولة محفوظ)', async () => {
  const { s, user } = await ownerUser('pln0');
  await repo.addProduct(user, s.tenantId, { title: 'عطر شرقي', price: 400, stock: 5 });
  const plan = await repo.generatePlan(user, s.tenantId, { weekStart: (((d)=>(d.setUTCDate(d.getUTCDate()+7+((6-d.getUTCDay()+7)%7)),d.toISOString().slice(0,10)))(new Date())), idempotencyKey: 'r141-plan-2' });
  assert.ok(plan.items.every((it) => it.caption.includes('للطلب راسلنا')), 'القالب الافتراضي محفوظ');
});
