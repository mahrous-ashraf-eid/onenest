-- Reopen only after a new shopper-origin inbound row has passed INSERT RLS.
-- No channel UPDATE policy or callable mutator is introduced.
create function reopen_conversation_on_shopper_message() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if new.direction<>'inbound' or new.message_origin<>'shopper' then return new;end if;
 if session_user<>'wakeel_app' or new.tenant_id is distinct from current_setting('app.tenant_id',true)
    or not coalesce(public.tenant_ctx_valid() or public.tenant_channel_ctx_valid(),false)
 then raise exception 'signed inbound context required' using errcode='42501';end if;
 update public.conversations cv set status='open'
 where cv.id=new.conversation_id and cv.tenant_id=new.tenant_id and cv.status='resolved'
 and (public.tenant_ctx_valid() or (public.tenant_channel_ctx_valid() and cv.channel_id=current_setting('app.channel_id',true)));
 return new;
end $$;
revoke all on function reopen_conversation_on_shopper_message() from public,wakeel_app,wakeel_auth,wakeel_platform,wakeel_fixture_review;
create trigger reopen_on_shopper_message after insert on inbox_messages
for each row execute function reopen_conversation_on_shopper_message();
