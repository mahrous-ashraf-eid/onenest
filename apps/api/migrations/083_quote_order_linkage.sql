-- 083: نسب عكسي للعرض — حالة التحضير المحلي تعرض الأوردر المرتبط بالمسودة (إن وُجد).
-- قراءة فقط: لا بوابة ولا تفويض؛ الأوردر يقوم على مساره المستقل (039..059) والمسودة
-- لا تفوّض شيئًا. الترتيب حتمي: الأحدث created_at ثم id كسرًا للتعادل.
create or replace function get_local_sales_status(p_conversation text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();items jsonb;
begin
 perform outbound_owner_boundary();
 if not exists(select 1 from conversations where id=p_conversation and tenant_id=t) then return jsonb_build_object('error','not-found');end if;
 select coalesce(jsonb_agg(x.v order by x.id desc),'[]'::jsonb) into items from (
  select op.id,jsonb_build_object('id',op.id,'quoteId',op.quote_id,'text',ob.content_snapshot->>'text',
   'outboundState',ob.state,'costState',r.state,'uncertain',r.outcome_uncertain,'reviewRequired',r.reconciliation_required,
   'grantRevoked',g.revoked,'grantStopped',g.stopped,'grantExpired',clock_timestamp()>=g.ends_at,'grantChanged',g.revision<>op.grant_revision,
   'catalogChanged',p.id is null or p.status<>'active' or p.price<>sq.unit_price or p.stock<sq.qty or p.title is distinct from sq.title_snapshot,
   'newerInquiry',exists(select 1 from inbox_messages im where im.conversation_id=sq.conversation_id and im.direction='inbound' and (im.created_at,im.id)>(select created_at,id from inbox_messages where id=sq.message_id)),
   'orderId',(select o.id from orders o where o.tenant_id=t and o.source_quote_id=op.quote_id order by o.created_at desc,o.id desc limit 1),
   'orderStatus',(select o.status from orders o where o.tenant_id=t and o.source_quote_id=op.quote_id order by o.created_at desc,o.id desc limit 1),
   'localFixture',true,'sendAuthorized',false,'createdAt',op.created_at) v
  from local_sales_operations op join sales_quotes sq on sq.id=op.quote_id and sq.tenant_id=t
  join outbound_ledger ob on ob.id=op.outbound_id and ob.tenant_id=t
  join local_cost_reservations r on r.id=op.reservation_id and r.tenant_id=t
  join local_cost_grants g on g.id=op.grant_id and g.tenant_id=t
  left join products p on p.id=sq.product_id and p.tenant_id=t
  where op.tenant_id=t and sq.conversation_id=p_conversation order by op.id desc limit 20
 ) x;
 return jsonb_build_object('operations',items,'localFixture',true,'sendAuthorized',false);
end $$;
revoke all on function get_local_sales_status(text) from public;
grant execute on function get_local_sales_status(text) to wakeel_app;
