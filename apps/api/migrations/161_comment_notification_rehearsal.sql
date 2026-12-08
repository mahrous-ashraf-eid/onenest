-- Offline normalized notification provenance only; no connected/provider trust grant.
alter table post_comments add column notification_rehearsal jsonb check(notification_rehearsal is null or jsonb_typeof(notification_rehearsal)='object');
