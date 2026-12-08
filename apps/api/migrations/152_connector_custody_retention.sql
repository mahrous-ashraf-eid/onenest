-- Preserve ciphertext until an explicit custody retention/deletion policy exists.
-- Explicit bounded maintenance. No caller-controlled age, tenant or cutoff.
create or replace function cleanup_connector_auth_attempts() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare t text:=publish_owner_check();removed integer;begin
 perform pg_advisory_xact_lock(hashtextextended('connector-auth:'||t,0));
 perform outbound_owner_boundary();
 with victims as(
  select id from connector_auth_attempts a where tenant_id=t
   and not exists(select 1 from connector_token_quarantine q where q.attempt_id=a.id)
   and created_at<clock_timestamp()-interval '30 days'
   and expires_at<clock_timestamp()-interval '30 days'
   and (claimed_at is null or claimed_at<clock_timestamp()-interval '30 days')
  order by id limit 1000 for update
 ), deleted as(delete from connector_auth_attempts a using victims v where a.id=v.id returning a.id)
 select count(*) into removed from deleted;
 return jsonb_build_object('removed',removed,'retentionDays',30,'connectionEstablished',false);
end $$;
revoke all on function cleanup_connector_auth_attempts() from public,wakeel_auth,wakeel_platform,wakeel_fixture_review;
grant execute on function cleanup_connector_auth_attempts() to wakeel_app;
