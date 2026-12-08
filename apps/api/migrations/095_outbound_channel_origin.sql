-- 095: أصل القناة/الصفحة لسجل الصادر (مراجعة 128): إيصال وبهوك موقَّع لقناة B كان
-- يطبَّق على عملية قناة A عند تطابق MID/المستلم داخل المستأجر. الارتباط الصريح:
-- العملية تُربط بقناة أصلها مرة واحدة (غير قابلة للتغيير)، ومسار إيصال القناة
-- يرفض (held) أي إيصال يصل عبر قناة أخرى. عملية بلا أصل مربوط تبقى على فرادة MID
-- داخل المستأجر — قيد موثق لا برهان عزل.
alter table outbound_ledger add column if not exists channel_origin text;

create or replace function bind_outbound_channel(p_id bigint, p_channel text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check(); r outbound_ledger%rowtype;
begin
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 perform outbound_owner_boundary();
 if p_channel is null or p_channel !~ '^[a-z0-9_]{1,40}$'
 or not exists(select 1 from tenant_channels where id=p_channel and tenant_id=t) then
  return jsonb_build_object('error','invalid-channel');
 end if;
 if r.channel_origin is not null then
  if r.channel_origin<>p_channel then return jsonb_build_object('error','origin-immutable'); end if;
  return jsonb_build_object('id',r.id,'channelOrigin',r.channel_origin,'duplicate',true,'sendAuthorized',false);
 end if;
 update outbound_ledger set channel_origin=p_channel,updated_at=now() where id=r.id;
 insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor)
  values(t,r.id,r.state,r.state,'bind-channel:'||current_setting('app.user_id'));
 return jsonb_build_object('id',r.id,'channelOrigin',p_channel,'duplicate',false,'sendAuthorized',false);
end $$;
revoke all on function bind_outbound_channel(bigint,text) from public;
grant execute on function bind_outbound_channel(bigint,text) to wakeel_app;

-- عملية المبيعات المحلية تربط عمليتها الصادرة بقناة أصلها فور إعدادها (068 + سطر الربط)
create or replace function prepare_local_sales_operation(p_quote text,p_grant bigint,p_revision integer,p_max bigint,p_rate text,p_valid timestamptz) returns jsonb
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
  if not (o ? 'error') then perform bind_outbound_channel((o->>'id')::bigint, cv.channel_id); end if;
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

-- مسار إيصال القناة يحجر الإيصالات العابرة للقنوات (النواة verbatim + فحص الأصل)
create or replace function ingest_receipt_core(p_tenant text, p_boundary text, p_outbound_id bigint, p_provider_message_id text, p_recipient_e164 text, p_status text, p_receipt_at timestamptz, p_raw jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=p_tenant; r outbound_ledger%rowtype; h text; cur_rank int; new_rank int;
  actor text:=coalesce(nullif(current_setting('app.user_id',true),''),'channel:'||current_setting('app.channel_id',true));
begin
 if p_status is null or p_status not in ('sent','delivered','read','failed')
 or p_provider_message_id is null or length(p_provider_message_id) not between 1 and 200 or p_provider_message_id ~ '[[:space:]]'
 or p_recipient_e164 is null or p_recipient_e164 !~ '^\+[1-9][0-9]{6,14}$|^psid:[0-9]{1,32}$'
 or p_receipt_at is null or p_raw is null or jsonb_typeof(p_raw)<>'object'
 or octet_length(p_raw::text)>16384 then
  return jsonb_build_object('error','invalid-receipt');
 end if;
 h:=encode(digest(convert_to(p_raw::text,'UTF8'),'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('outbound:'||t,0));
 select * into r from outbound_ledger where id=p_outbound_id and tenant_id=t for update;
 if not found then return jsonb_build_object('error','not-found'); end if;
 if p_boundary='owner' then perform outbound_owner_boundary();
 elsif p_boundary='channel' then
  if not tenant_channel_ctx_valid() then raise exception 'active signed channel context required' using errcode='42501'; end if;
 else raise exception 'unknown boundary' using errcode='42501'; end if;
 -- أصل القناة (095): إيصال يصل عبر قناة غير قناة العملية يُحجر ولا يمس العملية —
 -- فرادة MID داخل المستأجر ليست برهان عزل بين الصفحات
 if p_boundary='channel' and r.channel_origin is not null
 and r.channel_origin is distinct from nullif(current_setting('app.channel_id',true),'') then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','channel-origin-mismatch',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','channel-origin-mismatch','sendAuthorized',false,'localFixture',true);
 end if;
 if exists(select 1 from outbound_receipt_evidence where tenant_id=t and raw_hash=h) then
  return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
 end if;
 if r.provider_message_id is null then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','no-acceptance-recorded',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','no-acceptance-recorded','sendAuthorized',false,'localFixture',true);
 end if;
 if r.provider_message_id<>p_provider_message_id or r.destination<>p_recipient_e164 then
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,null,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','unmatched-message-or-recipient',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','unmatched-message-or-recipient','sendAuthorized',false,'localFixture',true);
 end if;
 cur_rank:=case r.state when 'accepted' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else null end;
 if cur_rank is null and r.state<>'failed' then
  update outbound_ledger set hold_reason=coalesce(hold_reason,'receipt-on-'||r.state),updated_at=now() where id=r.id;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'held','invalid-current-state',p_raw);
  return jsonb_build_object('state',r.state,'verdict','held','reason','invalid-current-state','sendAuthorized',false,'localFixture',true);
 end if;
 if p_status='failed' then
  if r.state='failed' then
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate',null,p_raw);
   return jsonb_build_object('state','failed','verdict','duplicate','sendAuthorized',false,'localFixture',true);
  end if;
  if cur_rank>=2 then
   update outbound_ledger set hold_reason=coalesce(hold_reason,'conflicting-receipts'),updated_at=now() where id=r.id;
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','failure-after-delivery-evidence',p_raw);
   return jsonb_build_object('state',r.state,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  update outbound_ledger set state='failed',updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,'failed',actor);
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null,p_raw);
  return jsonb_build_object('state','failed','verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 new_rank:=case p_status when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 end;
 if r.state='failed' then
  if new_rank>=2 then
   update outbound_ledger set state=p_status,hold_reason=coalesce(hold_reason,'failure-superseded-by-delivery-evidence'),updated_at=now() where id=r.id;
   insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,'failed',p_status,actor);
   insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
    values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'conflict','delivery-supersedes-failure',p_raw);
   return jsonb_build_object('state',p_status,'verdict','conflict','conflict',true,'sendAuthorized',false,'localFixture',true);
  end if;
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate','kept-failed-state',p_raw);
  return jsonb_build_object('state','failed','verdict','duplicate','conflict',true,'sendAuthorized',false,'localFixture',true);
 end if;
 if new_rank>cur_rank then
  update outbound_ledger set state=p_status,updated_at=now() where id=r.id;
  insert into outbound_ledger_events(tenant_id,outbound_id,from_state,to_state,actor) values(t,r.id,r.state,p_status,actor);
  insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
   values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'applied',null,p_raw);
  return jsonb_build_object('state',p_status,'verdict','applied','sendAuthorized',false,'localFixture',true);
 end if;
 insert into outbound_receipt_evidence(tenant_id,outbound_id,provider_message_id,recipient_e164,status,receipt_at,raw_hash,verdict,note,raw_payload)
  values(t,r.id,p_provider_message_id,p_recipient_e164,p_status,p_receipt_at,h,'duplicate',null,p_raw);
 return jsonb_build_object('state',r.state,'verdict','duplicate','sendAuthorized',false,'localFixture',true);
end $$;
revoke all on function ingest_receipt_core(text,text,bigint,text,text,text,timestamptz,jsonb) from public, wakeel_app, wakeel_auth;
