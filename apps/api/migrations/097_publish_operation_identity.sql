-- 097: هوية عملية نشر دائمة (مراجعة 129/130): الحاوية/النشر يُسجَّلان قبل وبعد كل
-- نداء مزوّد. إعادة بعد نجاح لا تنادي المزوّد إطلاقًا؛ استئناف pending يعيد
-- استخدام الحاوية المعروفة؛ الانهيار الغامض (قبل تسجيل الحاوية أو أثناء النشر)
-- يتحول reconciling — لا إعادة نشر أبدًا.
create table local_publish_operations (
 id bigserial primary key, tenant_id text not null references tenants(id),
 reservation_id bigint not null, ig_user text not null, image_url text not null, caption text not null,
 state text not null default 'dispatching' check(state in ('dispatching','container-created','publishing','published','reconciling')),
 container_id text, publish_id text, reconcile_reason text,
 created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,reservation_id)
);
revoke all on local_publish_operations from public,wakeel_app;

-- بدء/قراءة ذرّية تحت قفل التكلفة: الصف الموجود يعاد كما هو (العامل يقرر من حالته)
create or replace function publish_op_begin(p_reservation bigint, p_ig_user text, p_image_url text, p_caption text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r local_publish_operations%rowtype; ins boolean:=false;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 perform outbound_owner_boundary();
 if p_reservation is null or p_ig_user is null or p_ig_user !~ '^[0-9]{1,32}$'
 or p_image_url is null or length(p_image_url) not between 1 and 2000
 or p_caption is null or length(p_caption) not between 1 and 2200 then
  return jsonb_build_object('error','invalid-operation');
 end if;
 if not exists(select 1 from local_cost_reservations where id=p_reservation and tenant_id=t) then
  return jsonb_build_object('error','reservation-not-found');
 end if;
 select * into r from local_publish_operations where tenant_id=t and reservation_id=p_reservation;
 if found then
  -- الغلاف المقصود غير قابل للتغيير: أي اختلاف حساب/وسائط/تعليق = تعارض صريح
  -- قبل أي أثر أو إعادة مضللة؛ التطابق الحرفي هو الإعادة الوحيدة الآمنة
  if r.ig_user is distinct from p_ig_user or r.image_url is distinct from p_image_url or r.caption is distinct from p_caption then
   return jsonb_build_object('error','operation-conflict','sendAuthorized',false,'localFixture',true);
  end if;
 else
  insert into local_publish_operations(tenant_id,reservation_id,ig_user,image_url,caption)
   values(t,p_reservation,p_ig_user,p_image_url,p_caption) returning * into r; ins:=true;
 end if;
 return jsonb_build_object('id',r.id,'state',r.state,'containerId',r.container_id,'publishId',r.publish_id,
  'reconcileReason',r.reconcile_reason,'inserted',ins,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function publish_op_begin(bigint,text,text,text) from public;
grant execute on function publish_op_begin(bigint,text,text,text) to wakeel_app;

-- انتقالات حالة صارمة: كل انتقال من حالة محددة فقط، وإلا خطأ يمنع تزييف الاستئناف
create or replace function publish_op_transition(p_id bigint, p_from text, p_to text, p_container text default null, p_publish text default null, p_reason text default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r local_publish_operations%rowtype; ins boolean:=false;
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 perform outbound_owner_boundary();
 select * into r from local_publish_operations where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 if r.state is distinct from p_from then return jsonb_build_object('error','state-conflict','state',r.state); end if;
 if (p_from,p_to) not in (('dispatching','container-created'),('container-created','publishing'),('publishing','published'),('dispatching','reconciling'),('container-created','reconciling'),('publishing','reconciling')) then
  return jsonb_build_object('error','invalid-transition');
 end if;
 update local_publish_operations set state=p_to,
  container_id=coalesce(p_container,container_id), publish_id=coalesce(p_publish,publish_id),
  reconcile_reason=coalesce(p_reason,reconcile_reason), updated_at=clock_timestamp() where id=r.id;
 return jsonb_build_object('id',r.id,'state',p_to,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function publish_op_transition(bigint,text,text,text,text,text) from public;
grant execute on function publish_op_transition(bigint,text,text,text,text,text) to wakeel_app;

-- نتيجة الربط تُفحص صراحةً في الإعداد (مراجعة 130) — لا تجاهل للإرجاع
create or replace function prepare_local_sales_operation(p_quote text,p_grant bigint,p_revision integer,p_max bigint,p_rate text,p_valid timestamptz) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();q sales_quotes%rowtype;cv conversations%rowtype;pr products%rowtype;bnd jsonb;
 g local_cost_grants%rowtype;op local_sales_operations%rowtype;recipient text;caption text;h text;key text;r jsonb;o jsonb;reason text;
begin
 -- Fixed global ordering for these two ledgers; lower functions reacquire same locks.
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 perform outbound_owner_boundary();
 select * into q from sales_quotes where id=p_quote and tenant_id=t for update;
 if not found then return jsonb_build_object('error','quote-not-found'); end if;
 select * into cv from conversations where id=q.conversation_id and tenant_id=t for update;
 if not found or cv.channel_id is null or cv.external_participant is null then return jsonb_build_object('error','unbound-recipient'); end if;
 recipient:='+'||cv.external_participant;
 if recipient !~ '^\+[1-9][0-9]{6,14}$' then return jsonb_build_object('error','unsupported-recipient'); end if;
 select * into g from local_cost_grants where id=p_grant and tenant_id=t for update;
 if not found then return jsonb_build_object('error','grant-not-found'); end if;
 if g.provider_account<>cv.channel_id or g.action_class<>'sales-reply' or g.recipient_scope<>recipient then return jsonb_build_object('error','scope-mismatch'); end if;
 if g.revoked or g.stopped or g.revision is distinct from p_revision or clock_timestamp()<g.starts_at or clock_timestamp()>=g.ends_at then return jsonb_build_object('error','inactive-grant'); end if;
 select * into op from local_sales_operations where tenant_id=t and message_id=q.message_id;
 if found then
  if op.quote_id<>q.id or op.grant_id<>g.id or op.grant_revision<>p_revision then return jsonb_build_object('error','operation-conflict'); end if;
  -- Revalidate exact reservation inputs, no second hold on replay.
  r:=reserve_local_cost(g.id,p_revision,'sales:'||q.message_id,op.envelope_hash,g.currency,g.scale,p_max,p_rate,p_valid);
  if r ? 'error' then return r; end if;
  return jsonb_build_object('id',op.id,'reservationId',op.reservation_id,'outboundId',op.outbound_id,'duplicate',true,'localFixture',true,'sendAuthorized',false);
 end if;
 -- Quote is a draft. Missing details are never inferred from a heuristic empty list.
 -- This envelope is an indicative product quote, not order confirmation or payment.
 if q.status<>'open' or q.title_snapshot is null then return jsonb_build_object('error','quote-not-current'); end if;
 if exists(select 1 from inbox_messages where conversation_id=q.conversation_id and direction='inbound' and (created_at,id)>(select created_at,id from inbox_messages where id=q.message_id)) then return jsonb_build_object('error','newer-inquiry'); end if;
 select * into pr from products where id=q.product_id and tenant_id=t for update;
 if not found or pr.status<>'active' or pr.price<>q.unit_price or pr.stock<q.qty or pr.title<>q.title_snapshot then return jsonb_build_object('error','catalog-changed'); end if;
 if not exists(select 1 from tenant_channels where id=cv.channel_id and tenant_id=t and status='active') then return jsonb_build_object('error','channel-inactive'); end if;
 caption:='عرض مبدئي فقط: '||q.title_snapshot||'، الكمية '||q.qty||'، سعر القطعة '||q.unit_price||' جنيه. ليس تأكيد طلب أو دفع. يلزم التحقق من الشحن والتفاصيل وموافقتك على الشروط قبل إنشاء الطلب.';
 h:=encode(digest(convert_to(jsonb_build_array(cv.channel_id,recipient,q.id,q.message_id,caption)::text,'UTF8'),'sha256'),'hex');
 key:='sales:'||q.message_id;
 begin
  r:=reserve_local_cost(g.id,p_revision,key,h,g.currency,g.scale,p_max,p_rate,p_valid);
  if r ? 'error' then reason:=r->>'error';raise exception 'local preparation failed';end if;
  o:=prepare_outbound(key,recipient,jsonb_build_object('text',caption));
  if not (o ? 'error') then
   bnd:=bind_outbound_channel((o->>'id')::bigint, cv.channel_id);
   if bnd ? 'error' then reason:=bnd->>'error'; raise exception 'local preparation failed'; end if;
  end if;
  if o ? 'error' then reason:=o->>'error';raise exception 'local preparation failed';end if;
  insert into local_sales_operations(tenant_id,message_id,quote_id,grant_id,grant_revision,reservation_id,outbound_id,envelope_hash)
  values(t,q.message_id,q.id,g.id,g.revision,(r->>'id')::bigint,(o->>'id')::bigint,h) returning * into op;
 exception when raise_exception then
  return jsonb_build_object('error',coalesce(reason,'preparation-failed'),'sendAuthorized',false);
 end;
 return jsonb_build_object('id',op.id,'reservationId',op.reservation_id,'outboundId',op.outbound_id,'duplicate',false,'localFixture',true,'sendAuthorized',false);
end $$;
revoke all on function prepare_local_sales_operation(text,bigint,integer,bigint,text,timestamptz) from public;
grant execute on function prepare_local_sales_operation(text,bigint,integer,bigint,text,timestamptz) to wakeel_app;

-- تحرير سياج الادعاء عند الخروج الآمن (ليس في flight): الانهيار لا يحرّره
create or replace function release_publish_claim(p_reservation bigint) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();
begin
 perform pg_advisory_xact_lock(hashtextextended('local-cost:'||t,0));
 perform outbound_owner_boundary();
 update local_cost_reservations set dispatch_claimed=false where tenant_id=t and id=p_reservation;
 if not found then return jsonb_build_object('error','not-found'); end if;
 insert into local_cost_events(tenant_id,grant_id,reservation_id,event)
  select t,grant_id,id,'publish-claim-released' from local_cost_reservations where id=p_reservation;
 return jsonb_build_object('released',true,'sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function release_publish_claim(bigint) from public;
grant execute on function release_publish_claim(bigint) to wakeel_app;
