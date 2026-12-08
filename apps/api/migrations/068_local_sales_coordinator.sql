-- Connect existing sales quote to exact fixture envelope + cost hold atomically.
-- Never a sender or shopper order/consent/payment transition.
create table local_sales_operations (
 id bigserial primary key,tenant_id text not null references tenants(id),message_id text not null,
 quote_id text not null references sales_quotes(id),grant_id bigint not null references local_cost_grants(id),
 grant_revision integer not null,reservation_id bigint not null references local_cost_reservations(id),
 outbound_id bigint not null references outbound_ledger(id),envelope_hash text not null,
 created_at timestamptz not null default clock_timestamp(),unique(tenant_id,message_id),
 evidence_mode text not null default 'local_fixture' check(evidence_mode='local_fixture')
);
revoke all on local_sales_operations from public,wakeel_app;
create function prepare_local_sales_operation(p_quote text,p_grant bigint,p_revision integer,p_max bigint,p_rate text,p_valid timestamptz) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();q sales_quotes%rowtype;cv conversations%rowtype;pr products%rowtype;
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
