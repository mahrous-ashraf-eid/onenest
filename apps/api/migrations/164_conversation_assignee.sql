-- Local inbox: optional assignee (a member of the same tenant). No external effect.
alter table conversations add column if not exists assigned_to text;
