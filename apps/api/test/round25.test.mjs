import{fixtureDatabaseDir}from'./fixture-database.mjs';
// مراجعة 25: إعادة الحساب بلا تغيير فعلي لا تمسح تحقق الدفع ولا تأكيد العميل —
// الاحتكاك القديم (تحقق ← إعادة حساب ← تأكيد يفشل «غير مدفوع») لا يعود.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT = '5593'; process.env.PG_DATA_DIR = fixtureDatabaseDir();
const { bootDb } = await import('../src/db.mjs');
const { Repo } = await import('../src/repo.mjs');
const { createApp } = await import('../src/server.mjs');
let pools, app, base;
const raw = async (m, p, b, t) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return [r.status, await r.json().catch(() => ({}))]; };
let O, productId;
before(async () => {
  pools = await bootDb({ fresh: true, owner: true });
  app = createApp(new Repo(pools));
  await new Promise((r) => app.listen(8933, '127.0.0.1', r));
  base = 'http://127.0.0.1:8933';
  O = await new Repo(pools).signup({ email: 'r25@x.test', password: 'password123', businessName: 'A', name: 'A' });
  productId = (await raw('POST', `/api/tenants/${O.tenantId}/products`, { title: 'هودي', price: 500, stock: 9 }, O.token))[1].product.id;
});
after(async () => { app.closeAllConnections?.(); app.close(); await pools.stop(); });
const draft = (over = {}) => ({ productId, qty: 1, customerName: 'منى', phone: '01055544433', governorate: 'القاهرة', addressDetails: '12 ش', paymentMethod: 'instapay', paymentReference: 'R7', draftId: 'd25', ...over });

test('تحقق ثم إعادة حساب بلا تغيير: التحقق يثبت والتأكيد ينجح بالبصمة الجديدة', async () => {
  const s1 = await raw('POST', `/api/tenants/${O.tenantId}/orders`, draft(), O.token);
  assert.equal(s1[0], 201);
  const oid = s1[1].order.id;
  const v = await raw('POST', `/api/tenants/${O.tenantId}/orders/${oid}/payment`, { action: 'verify' }, O.token);
  assert.equal(v[1].order.paymentStatus, 'verified');
  const s2 = await raw('POST', `/api/tenants/${O.tenantId}/orders`, draft(), O.token);
  assert.equal(s2[1].draftExisting, true);
  assert.equal(s2[1].termsChanged, false);
  assert.equal(s2[1].order.id, oid, 'نفس المسودة لا مسودة جديدة');
  const c = await raw('POST', `/api/tenants/${O.tenantId}/orders/${oid}/confirm`, { expectedTotal: s2[1].order.total, termsFingerprint: s2[1].order.termsFingerprint }, O.token);
  assert.equal(c[0], 200, JSON.stringify(c[1]));
  assert.equal(c[1].order.status, 'confirmed');
});

test('تعديل مالي بعد التحقق يمسحه: مرجع جديد يعيد «بانتظار التحقق»', async () => {
  const s1 = await raw('POST', `/api/tenants/${O.tenantId}/orders`, draft({ draftId: 'd26' }), O.token);
  const oid = s1[1].order.id;
  await raw('POST', `/api/tenants/${O.tenantId}/orders/${oid}/payment`, { action: 'verify' }, O.token);
  const s2 = await raw('POST', `/api/tenants/${O.tenantId}/orders`, draft({ draftId: 'd26', paymentReference: 'R8' }), O.token);
  assert.equal(s2[1].termsChanged, true);
  const row = await pools.adminPool.query('select payment_status, payment_verified_at from orders where id=$1', [oid]);
  assert.equal(row.rows[0].payment_status, 'awaiting_verification');
  assert.equal(row.rows[0].payment_verified_at, null);
  const c = await raw('POST', `/api/tenants/${O.tenantId}/orders/${oid}/confirm`, { expectedTotal: s2[1].order.total, termsFingerprint: s2[1].order.termsFingerprint }, O.token);
  assert.equal(c[0], 409, "التأكيد بعد مسح التحقق مرفوض");
});
