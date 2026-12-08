// Entirely local simulation. Never connects to a store, WhatsApp or a customer.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { withCtx } from './db.mjs';
const uid = p => p + '_' + randomBytes(12).toString('hex');
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export class SandboxError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (status, code, message) => { throw new SandboxError(status, code, message); };
function text(value, name, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) bad(400, 'invalid_input', name + ' غير صالح');
  return value.trim();
}
function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) bad(400, 'invalid_input', name + ' غير صالح');
  return value;
}
function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const publicOrder = row => ({
  id: row.id, shopperId: row.shopper_id, productId: row.product_id,
  title: row.title, qty: row.qty, unitPriceMinor: row.unit_minor,
  shippingMinor: row.shipping_minor, totalMinor: Number(row.total_minor), currency: 'EGP',
  deliveryAddress: row.delivery_address, status: row.status, expiresAt: row.expires_at,
  customerName: row.customer_name, customerPhone: row.customer_phone, paymentMethod: row.payment_method,
  confirmedAt: row.confirmed_at, sandbox: true,
  consent: { mode:'merchant_simulation',shopperIdentityVerified:false,version:row.consent_version,
    summaryHash:row.summary_hash,actorId:row.confirmed_actor_id || row.quote_actor_id,
    actorRef:row.confirmed_actor_ref || row.quote_actor_ref,recordedAt:row.confirmed_at },
});

// This is a database-backed MOCK store, separate from the merchant's actual products/orders.
// Its inventory participates in the same SQL transaction as order confirmation.
// A remote store cannot inherit that atomicity. It needs its own idempotent API + reconciliation.
export class MockStoreAdapter {
  async put(c, tenantId, input) {
    const id = text(input.id, 'معرف المنتج');
    const title = text(input.title, 'اسم المنتج');
    const price = integer(input.unitPriceMinor, 'السعر بالقروش', 0, 100000000);
    const shipping = integer(input.shippingMinor, 'الشحن بالقروش', 0, 1000000);
    const stock = integer(input.stock, 'المخزون', 0, 1000000);
    // Serialize tenant catalog admission, then lock the product before checking its revision/stock.
    await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['sf-tenant:'+tenantId]);
    const old=await this.get(c,tenantId,id,true);
    if(old){
      if(input.expectedVersion!==old.version || input.expectedStock!==old.stock)
        bad(409,'catalog_conflict','الكتالوج أو المخزون تغير. أعد قراءته قبل التعديل');
      return (await c.query(`update sf_catalog set title=$3,unit_minor=$4,shipping_minor=$5,stock=$6,
        version=version+1 where tenant_id=$1 and id=$2 returning *`,[tenantId,id,title,price,shipping,stock])).rows[0];
    }
    const count=(await c.query('select count(*)::int as n from sf_catalog where tenant_id=$1',[tenantId])).rows[0].n;
    if(count>=100)bad(429,'catalog_limit','حد كتالوج المحاكاة ١٠٠ منتج');
    return (await c.query(`insert into sf_catalog(tenant_id,id,title,unit_minor,shipping_minor,stock)
      values($1,$2,$3,$4,$5,$6) returning *`,[tenantId,id,title,price,shipping,stock])).rows[0];
  }
  async get(c, tenantId, id, lock = false) {
    return (await c.query('select * from sf_catalog where tenant_id=$1 and id=$2' + (lock ? ' for update' : ''), [tenantId,id])).rows[0];
  }
  async reserve(c, tenantId, order) {
    const p = await this.get(c,tenantId,order.product_id,true);
    if (!p) bad(404,'product_missing','المنتج التجريبي غير موجود');
    if (p.version !== order.catalog_version) bad(409,'summary_changed','تفاصيل المنتج تغيرت. اطلب ملخصًا جديدًا وأكده');
    if (p.stock < order.qty) bad(409,'out_of_stock','المخزون لم يعد كافيًا. لم يتم إنشاء طلب مؤكد');
    await c.query('update sf_catalog set stock=stock-$3 where tenant_id=$1 and id=$2',[tenantId,p.id,order.qty]);
  }
}

// Durable local inbox, not a delivery receipt from WhatsApp. Unique id deduplicates retries.
export class MockMessageAdapter {
  constructor(pool) { this.pool = pool; }
  async beforeCommit() {} // no-op hook, used by a local regression subclass to hold this actual transaction
  async send(tenantId, event) {
    return withCtx(this.pool,{tenantId, tenantSig: event._sig || null, sessionHash: event._sh || '', userId: event._uid || ''}, async c => {
      const order=(await c.query('select erased_at from sf_orders where tenant_id=$1 and id=$2 for key share',[tenantId,event.order_id])).rows[0];
      if(!order || order.erased_at)return {suppressed:true};
      await c.query(`insert into sf_message_sink(tenant_id,id,destination,payload)
        values($1,$2,$3,$4) on conflict(tenant_id,id) do nothing`,[tenantId,event.id,event.destination,event.payload]);
      await this.beforeCommit(tenantId,event);
      return {mockAccepted:true}; // local acceptance, not delivered/read on WhatsApp
    });
  }
}

export class ShopperSandbox {
  constructor(pool, { store = new MockStoreAdapter(), messages = new MockMessageAdapter(pool) } = {}) {
    this.pool = pool; this.store = store; this.messages = messages;
    if (!(store instanceof MockStoreAdapter) || !(messages instanceof MockMessageAdapter))
      throw new Error('This sandbox accepts mock adapters only');
  }
  async handle(tenantId, action, input = {}, context = {}) {
    if (!input || Array.isArray(input) || typeof input !== 'object') bad(400,'invalid_input','جسم الطلب غير صالح');
    const tenantSig = context.tenantSig || null; const sessionHash = context.sessionHash || null; const userId = context.userId || '';
    if (action === 'catalog') return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId}, async c => ({ sandbox:true, product:await this.store.put(c,tenantId,input) }));
    if (action === 'catalog-read') return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c=>{
      const product=await this.store.get(c,tenantId,text(input.id,'معرف المنتج'));
      if(!product)bad(404,'product_missing','المنتج التجريبي غير موجود');
      return {sandbox:true,product};
    });
    if (action === 'quote') return this.quote(tenantId,input,context);
    if (action === 'confirm') return this.confirm(tenantId,input,context);
    if (action === 'status') return this.status(tenantId,input,context);
    if (action === 'dispatch') return this.dispatch(tenantId,context);
    if (action === 'retry') return this.retry(tenantId,input,context);
    if (action === 'cleanup') return this.cleanup(tenantId,context);
    if (action === 'erase') return this.erase(tenantId,input,context);
    bad(404,'unknown_action','غير موجود');
  }
  async quote(tenantId,input,{actorId,tenantSig=null,sessionHash=null,userId=''}={}) {
    actorId=text(actorId,'ممثل المحاكاة المصادق عليه');
    const shopper = text(input.shopperId,'معرف المتسوق التجريبي');
    const key = text(input.requestKey,'مفتاح الطلب');
    const product = text(input.productId,'معرف المنتج');
    const qty = integer(input.qty,'الكمية',1,100);
    const address = text(input.deliveryAddress,'عنوان التوصيل التجريبي',500);
    const customerName = text(input.customerName,'اسم العميل',120);
    const customerPhone = text(input.customerPhone,'هاتف العميل',20);
    if(!/^01[0-9]{9}$/.test(customerPhone)) bad(400,'invalid_phone','رقم الهاتف يجب أن يكون 11 رقمًا يبدأ بـ01');
    const paymentMethod = text(input.paymentMethod,'طريقة الدفع',20);
    if(!['cash','vodafone_cash','instapay'].includes(paymentMethod)) bad(400,'invalid_payment','طريقة الدفع: cash أو vodafone_cash أو instapay');
    const hash = digest([shopper,product,qty,address,customerName,customerPhone,paymentMethod]);
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c => {
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['sf-tenant:'+tenantId]);
      const old = (await c.query('select *,expires_at>now() as live from sf_orders where tenant_id=$1 and shopper_id=$2 and request_key=$3',[tenantId,shopper,key])).rows[0];
      if (old) {
        if (old.request_hash !== hash) bad(409,'key_conflict','المفتاح مستخدم لتفاصيل مختلفة');
        if (old.status==='summary') {
          if(!old.live)bad(409,'summary_expired','انتهى الملخص. أنشئ ملخصًا جديدًا');
          const current=await this.store.get(c,tenantId,old.product_id);
          if(!current || current.version!==old.catalog_version)bad(409,'summary_changed','تفاصيل الملخص تغيرت. أنشئ ملخصًا جديدًا');
        }
        return { sandbox:true,replayed:true,order:publicOrder(old),proofUnavailable:old.status==='summary',
          message:'إعادة القراءة لا تعيد رمز الموافقة. لبدء موافقة جديدة أنشئ ملخصًا بمفتاح جديد.' };
      }
      const quota=(await c.query(`select count(*) filter(where status='summary')::int as total,
        count(*) filter(where status='summary' and expires_at>now())::int as active,
        count(*) filter(where created_at>now()-interval '1 day')::int as daily
        from sf_orders where tenant_id=$1`,[tenantId])).rows[0];
      if(quota.total>=1000 || quota.active>=100 || quota.daily>=500)
        bad(429,'tenant_limit','بلغت حدود محاكاة الطلبات. نظف البيانات القديمة أو انتظر');
      const p = await this.store.get(c,tenantId,product);
      if (!p) bad(404,'product_missing','المنتج التجريبي غير موجود');
      if (p.stock < qty) bad(409,'out_of_stock','المخزون غير كافٍ');
      const token = randomBytes(24).toString('hex');
      const orderId=uid('demo_order');
      const agreed={productId:product,title:p.title,qty,unitPriceMinor:p.unit_minor,shippingMinor:p.shipping_minor,
        totalMinor:p.unit_minor*qty+p.shipping_minor,deliveryAddress:address,catalogVersion:p.version,currency:'EGP'};
      const summaryHash=digest([tenantId,orderId,shopper,agreed]);
      const {deliveryAddress:unusedAddress,...snapshot}=agreed;
      const o = (await c.query(`insert into sf_orders
        (tenant_id,id,shopper_id,request_key,request_hash,product_id,qty,title,unit_minor,shipping_minor,total_minor,catalog_version,delivery_address,customer_name,customer_phone,payment_method,confirmation_hash,expires_at,summary_hash,agreed_summary,quote_actor_id,quote_actor_ref,consent_version)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now()+interval '10 minutes',$18,$19,$20,$21,'sandbox-consent-v1') returning *`,
      [tenantId,orderId,shopper,key,hash,product,qty,p.title,p.unit_minor,p.shipping_minor,agreed.totalMinor,p.version,address,customerName,customerPhone,paymentMethod,digest(token),summaryHash,snapshot,actorId,digest(actorId)])).rows[0];
      return { sandbox:true, requiresExplicitConfirmation:true, inventoryReserved:false,
        order:publicOrder(o), confirmationToken:token,
        message:'محاكاة فقط: راجع المنتج والكمية والشحن والإجمالي والعنوان، ثم اضغط تأكيد. لم ينشأ طلب مؤكد بعد.' };
    });
  }
  async confirm(tenantId,input,{actorId,tenantSig=null,sessionHash=null,userId=''}={}) {
    actorId=text(actorId,'ممثل المحاكاة المصادق عليه');
    const shopper = text(input.shopperId,'معرف المتسوق التجريبي');
    const id = text(input.orderId,'معرف الطلب');
    const token = text(input.confirmationToken,'رمز الملخص');
    const summaryHash=text(input.summaryHash,'بصمة الملخص',64);
    const consentVersion=text(input.consentVersion,'إصدار الموافقة',50);
    if (input.confirm !== true) bad(400,'explicit_confirmation_required','التأكيد الصريح مطلوب');
    const expected = integer(input.expectedTotalMinor,'الإجمالي بالقروش',0,10001000000);
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c => {
      const o = (await c.query('select * from sf_orders where tenant_id=$1 and id=$2 and shopper_id=$3 for update',[tenantId,id,shopper])).rows[0];
      if (!o) bad(404,'order_missing','الطلب غير موجود لهذا المتسوق التجريبي');
      if (!o.confirmation_hash || !equal(o.confirmation_hash,digest(token))) bad(403,'wrong_summary','رمز الملخص غير صحيح');
      if(o.quote_actor_id!==actorId)bad(403,'actor_mismatch','التأكيد يجب أن يصدر من ممثل المحاكاة الذي راجع الملخص');
      if(o.summary_hash!==summaryHash || o.consent_version!==consentVersion)
        bad(409,'consent_mismatch','الموافقة لا تطابق إصدار وبصمة الملخص');
      if (Number(o.total_minor) !== expected) bad(409,'total_changed','الإجمالي لا يطابق الملخص');
      if (o.status === 'confirmed') return { sandbox:true,replayed:true,order:publicOrder(o) };
      const live = await c.query('select expires_at > now() as live from sf_orders where tenant_id=$1 and id=$2',[tenantId,id]);
      if (!live.rows[0].live) bad(409,'summary_expired','انتهت صلاحية الملخص. اطلب ملخصًا جديدًا وأكده');
      await this.store.reserve(c,tenantId,o);
      const updated = (await c.query("update sf_orders set status='confirmed',confirmed_at=now(),proof_consumed_at=now(),confirmed_actor_id=$3,confirmed_actor_ref=$4 where tenant_id=$1 and id=$2 and proof_consumed_at is null returning *",[tenantId,id,actorId,digest(actorId)])).rows[0];
      if(!updated)bad(409,'proof_consumed','استُخدم رمز الموافقة');
      for (const destination of ['mock-shopper','mock-merchant']) {
        await c.query(`insert into sf_outbox(tenant_id,id,order_id,destination,payload) values($1,$2,$3,$4,$5)`,
        [tenantId,uid('demo_notice'),id,destination,{ sandbox:true,kind:'order_confirmed',order:{id:updated.id,title:updated.title,qty:updated.qty,totalMinor:Number(updated.total_minor),currency:'EGP'},
          message:destination === 'mock-merchant' ? 'طلب تجريبي مؤكد. لا شحن ولا تحصيل فعلي.' : 'تم تأكيد طلبك في المحاكاة فقط. لا شراء فعلي.' }]);
      }
      return { sandbox:true,order:publicOrder(updated),notificationState:'pending',paymentState:'not_collected_mock' };
    });
  }
  async status(tenantId,input,{tenantSig=null,sessionHash=null,userId=''}={}) {
    const id = text(input.orderId,'معرف الطلب');
    const shopper = text(input.shopperId,'معرف المتسوق التجريبي');
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c => {
      const o = (await c.query('select * from sf_orders where tenant_id=$1 and id=$2 and shopper_id=$3',[tenantId,id,shopper])).rows[0];
      if (!o) bad(404,'order_missing','الطلب غير موجود');
      const notifications = (await c.query('select id,destination,status,attempts,last_error,next_attempt_at from sf_outbox where tenant_id=$1 and order_id=$2 order by destination',[tenantId,id])).rows;
      const inventory = await this.store.get(c,tenantId,o.product_id);
      return { sandbox:true,order:publicOrder(o),stockRemaining:inventory.stock,notifications };
    });
  }
  async dispatch(tenantId,{tenantSig=null,sessionHash=null,userId=''}={}) {
    const results=[];
    // Claim one row and COMMIT before calling the adapter. Even a pool of size 1 works.
    // Each claim/attempt is durable independently of every later event in the batch.
    for(let i=0;i<20;i++){
      const e=await withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c=>{
        await c.query(`update sf_outbox set status='attention',last_error='lease_expired',lease_token=null
          where tenant_id=$1 and status='processing' and lease_expires_at<=now() and attempts>=3`,[tenantId]);
        const row=(await c.query(`select * from sf_outbox where tenant_id=$1 and attempts<3
          and ((status='pending' and next_attempt_at<=now()) or (status='processing' and lease_expires_at<=now()))
          order by queue_seq limit 1 for update skip locked`,[tenantId])).rows[0];
        if(!row)return null;
        return (await c.query(`update sf_outbox set status='processing',attempts=attempts+1,
          lease_token=$3,lease_expires_at=now()+interval '30 seconds' where tenant_id=$1 and id=$2 returning *`,
        [tenantId,row.id,uid('lease')])).rows[0];
      });
      if(!e)break;
      let state;
      try{
        e._sig=tenantSig; e._sh=sessionHash; e._uid=userId; const receipt=await this.messages.send(tenantId,e);
        if(receipt?.suppressed===true)state='erased';
        else if(receipt?.mockAccepted===true)state='sent';
        else throw new Error('mock_rejected');
      }catch{state=e.attempts>=3?'attention':'pending';}
      const changed=await withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},c=>c.query(`update sf_outbox set status=$4,
        sent_at=case when $4='sent' then now() else sent_at end,
        last_error=case when $4 in ('sent','erased') then null else 'mock_send_failed' end,
        next_attempt_at=now()+interval '30 seconds',lease_token=null,lease_expires_at=null
        where tenant_id=$1 and id=$2 and lease_token=$3 and status='processing' returning id`,
      [tenantId,e.id,e.lease_token,state]));
      results.push({id:e.id,state:changed.rowCount?(state==='sent'?'mock_accepted':state):'stale_lease'});
    }
    return {sandbox:true,results};
  }
  async retry(tenantId,input,{tenantSig=null,sessionHash=null,userId=''}={}) {
    const id = text(input.notificationId,'معرف الإشعار');
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c => {
      const r = await c.query(`update sf_outbox set status='pending',attempts=0,next_attempt_at=now(),last_error=null
        where tenant_id=$1 and id=$2 and status='attention' returning id`,[tenantId,id]);
      if (!r.rowCount) bad(409,'retry_not_available','إعادة المحاولة اليدوية متاحة للإشعار المتعثر فقط');
      return {sandbox:true,notificationId:id,state:'pending'};
    });
  }
  async cleanup(tenantId,{tenantSig=null,sessionHash=null,userId=''}={}) {
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c=>{
      await c.query('select pg_advisory_xact_lock(hashtextextended($1,0))',['sf-tenant:'+tenantId]);
      const ids=(await c.query(`select id from sf_orders where tenant_id=$1 and
        status='summary' and expires_at<now()-interval '1 day'
        order by id limit 200 for update`,[tenantId])).rows.map(x=>x.id);
      if(!ids.length)return {sandbox:true,removed:0};
      await c.query(`delete from sf_message_sink where tenant_id=$1 and id in
        (select id from sf_outbox where tenant_id=$1 and order_id=any($2::text[]))`,[tenantId,ids]);
      await c.query('delete from sf_outbox where tenant_id=$1 and order_id=any($2::text[])',[tenantId,ids]);
      await c.query('delete from sf_orders where tenant_id=$1 and id=any($2::text[])',[tenantId,ids]);
      return {sandbox:true,removed:ids.length};
    });
  }
  async erase(tenantId,input,{tenantSig=null,sessionHash=null,userId=''}={}) {
    const shopper=text(input.shopperId,'المتسوق التجريبي');
    return withCtx(this.pool,{tenantId, tenantSig, sessionHash, userId},async c=>{
      const ids=(await c.query('select id from sf_orders where tenant_id=$1 and shopper_id=$2 order by id for update',[tenantId,shopper])).rows.map(x=>x.id);
      if(!ids.length)return {sandbox:true,erased:0};
      await c.query(`update sf_message_sink set payload='{"sandbox":true,"erased":true}'::jsonb
        where tenant_id=$1 and id in(select id from sf_outbox where tenant_id=$1 and order_id=any($2::text[]))`,[tenantId,ids]);
      await c.query(`update sf_outbox set payload='{"sandbox":true,"erased":true}'::jsonb,
        status=case when status='sent' then 'sent' else 'erased' end,lease_token=null,lease_expires_at=null,last_error=null
        where tenant_id=$1 and order_id=any($2::text[])`,[tenantId,ids]);
      for(const id of ids)await c.query(`update sf_orders set shopper_id='[erased]',delivery_address='[erased]',
        customer_name=null,customer_phone=null,payment_method=null,
        request_key=$3,request_hash='',confirmation_hash=null,summary_hash=null,
        agreed_summary=coalesce(agreed_summary,'{}'::jsonb)||'{"personalDataErased":true}'::jsonb,
        erased_at=now() where tenant_id=$1 and id=$2`,[tenantId,id,uid('erased')]);
      return {sandbox:true,erased:ids.length};
    });
  }

}
