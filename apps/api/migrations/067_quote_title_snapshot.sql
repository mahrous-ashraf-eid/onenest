-- Future quote envelopes use the stored title as well as stored exact money.
-- Legacy title is unknowable; leave null rather than relabel historical quotes.
alter table sales_quotes add column title_snapshot text;
