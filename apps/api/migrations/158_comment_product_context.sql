-- Explicit local test context, not a verified provider post-product binding.
alter table comment_replies add column product_context jsonb check(product_context is null or jsonb_typeof(product_context)='object');
