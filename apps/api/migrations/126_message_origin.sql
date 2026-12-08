-- Origin is server-written metadata, never inferred from shopper-controlled text.
-- Existing rows remain shopper-origin, even if their body resembles a system event.
alter table inbox_messages add column message_origin text not null default 'shopper' check(message_origin in('shopper','system'));
create or replace function get_order_message_review(p_order text) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare o public.orders%rowtype;r public.order_message_reviews%rowtype;m record;pending boolean;
begin
 if session_user<>'wakeel_app' or not coalesce(public.tenant_ctx_valid() or public.tenant_channel_ctx_valid(),false) then raise exception 'signed context required' using errcode='42501';end if;
 select * into o from public.orders where id=p_order and tenant_id=current_setting('app.tenant_id',true);
 if not found then return null;end if;
 if public.tenant_channel_ctx_valid() and o.source_channel_id is distinct from current_setting('app.channel_id',true) then return null;end if;
 select * into r from public.order_message_reviews where order_id=o.id;
 if not found then return null;end if;
 select id,ingress_seq into m from public.inbox_messages where tenant_id=o.tenant_id and conversation_id=r.conversation_id and direction='inbound'
 and message_origin='shopper' order by ingress_seq desc limit 1;
 select exists(select 1 from public.inbox_messages where tenant_id=o.tenant_id and conversation_id=r.conversation_id and direction='inbound' and ingress_seq>r.reviewed_seq
 and message_origin='shopper' and not public.order_review_consent_only(body)) into pending;
 return jsonb_build_object('pending',pending,'reviewedSeq',r.reviewed_seq::text,'latestSeq',coalesce(m.ingress_seq,0)::text,'latestMessageId',m.id,'revision',r.revision,'reviewedAt',r.reviewed_at,'reviewedBy',r.reviewed_by,'termsFingerprint',r.terms_fingerprint,
 'truncated',(select count(*)>200 from public.inbox_messages where tenant_id=o.tenant_id and conversation_id=r.conversation_id and direction='inbound' and ingress_seq>r.reviewed_seq),
 'messages',(select coalesce(jsonb_agg(x order by x.seq),'[]'::jsonb) from (select id,ingress_seq::text as seq,body from public.inbox_messages where tenant_id=o.tenant_id and conversation_id=r.conversation_id and direction='inbound' and ingress_seq>r.reviewed_seq
 and message_origin='shopper' order by ingress_seq desc limit 200)x));
end $$;
create or replace function acknowledge_order_messages(p_order text,p_message text,p_seq bigint,p_revision bigint,p_fingerprint text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=public.outbound_owner_boundary();o public.orders%rowtype;r public.order_message_reviews%rowtype;m record;
begin
 if session_user<>'wakeel_app' then raise exception 'app caller required' using errcode='42501';end if;
 select * into o from public.orders where id=p_order and tenant_id=t;
 if not found then return jsonb_build_object('error','order_missing');end if;
 perform pg_advisory_xact_lock(hashtextextended('conversation:'||t||':'||o.source_conversation_id,0));
 select * into o from public.orders where id=p_order and tenant_id=t for update;
 select * into r from public.order_message_reviews where order_id=o.id for update;
 if not found or o.status not in('summary','customer_confirmed') then return jsonb_build_object('error','review_unavailable');end if;
 select id,ingress_seq into m from public.inbox_messages where tenant_id=t and conversation_id=r.conversation_id and direction='inbound'
 and message_origin='shopper' order by ingress_seq desc limit 1;
 if (select count(*) from public.inbox_messages where tenant_id=t and conversation_id=r.conversation_id and direction='inbound' and ingress_seq>r.reviewed_seq)>200 then return jsonb_build_object('error','review_too_large');end if;
 if m.id is distinct from p_message or m.ingress_seq is distinct from p_seq or r.revision<>p_revision or o.terms_fingerprint is distinct from p_fingerprint then return jsonb_build_object('error','conversation_changed');end if;
 update public.order_message_reviews set reviewed_seq=m.ingress_seq,reviewed_message_id=m.id,terms_fingerprint=o.terms_fingerprint,reviewed_by=current_setting('app.user_id'),revision=revision+1,reviewed_at=clock_timestamp() where order_id=o.id;
 update public.orders set status='summary',customer_confirmed_at=null where id=o.id;
 return public.get_order_message_review(o.id);
end $$;
create or replace function enforce_order_message_review() returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare r jsonb;m record;pres record;
begin
 if new.source_quote_id is null or new.source_conversation_id is null or new.status not in('customer_confirmed','confirmed') or old.status=new.status then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended('conversation:'||new.tenant_id||':'||new.source_conversation_id,0));
 r:=public.get_order_message_review(new.id);
 if r is null or (r->>'pending')::boolean then raise exception 'order messages require review' using errcode='22023';end if;
 if (r->>'revision')::bigint>1 then
  if new.status='confirmed' and old.status='summary' then raise exception 'fresh shopper consent required after review' using errcode='22023';end if;
  if new.status='customer_confirmed' then
   select * into pres from public.channel_terms_presentations where order_id=new.id order by created_at desc,id desc limit 1;
   select id,ingress_seq,body into m from public.inbox_messages where tenant_id=new.tenant_id and conversation_id=new.source_conversation_id and direction='inbound'
    and message_origin='shopper' order by ingress_seq desc limit 1;
   if pres.id is null or pres.message_review_revision<>(r->>'revision')::bigint or pres.terms_fingerprint is distinct from new.terms_fingerprint
    or m.ingress_seq<=pres.presented_ingress_seq or not public.order_review_consent_only(m.body)
    then raise exception 'fresh shopper consent required after review' using errcode='22023';end if;
  end if;
 end if;

 return new;
end $$;

-- Existing known generated rows are not guessed from text on upgrade. They may
-- require a one-time owner review, safer than laundering shopper text as system.
