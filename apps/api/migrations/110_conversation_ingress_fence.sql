-- 110: ingress and consent commitment share one per-conversation lock at DB root.
-- Sequence assigned AFTER locking, not by transaction-start timestamp. Backfill
-- preserves legacy display ordering; no rows are removed or rewritten otherwise.
create sequence inbox_ingress_seq;
alter table inbox_messages add column ingress_seq bigint;
with ranked as (select id,row_number() over(order by created_at,id) n from inbox_messages)
update inbox_messages m set ingress_seq=r.n from ranked r where m.id=r.id;
select setval('inbox_ingress_seq',greatest(coalesce((select max(ingress_seq) from inbox_messages),0)+1,1),false);
alter table inbox_messages alter column ingress_seq set not null;
grant usage on sequence inbox_ingress_seq to wakeel_app;
create function fence_conversation_ingress() returns trigger language plpgsql as $$
begin
 if TG_OP='UPDATE' and (new.tenant_id<>old.tenant_id or new.conversation_id<>old.conversation_id) then
  raise exception 'inbox message identity is immutable';
 end if;
 if TG_OP='DELETE' then
  perform pg_advisory_xact_lock(hashtextextended('conversation:'||old.tenant_id||':'||old.conversation_id,0));
  return old;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('conversation:'||new.tenant_id||':'||new.conversation_id,0));
 if TG_OP='INSERT' or new.body is distinct from old.body or new.direction is distinct from old.direction then
  new.ingress_seq:=nextval('inbox_ingress_seq');
 else
  new.ingress_seq:=old.ingress_seq;
 end if;
 return new;
end $$;
revoke all on function fence_conversation_ingress() from public;
create trigger conversation_ingress_fence before insert or update or delete on inbox_messages
 for each row execute function fence_conversation_ingress();
create index inbox_messages_ingress on inbox_messages(tenant_id,conversation_id,ingress_seq desc);
