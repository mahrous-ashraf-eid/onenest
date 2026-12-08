alter table studio_briefs add column image_png bytea check(image_png is null or octet_length(image_png)<=1048576),add column image_meta jsonb check(image_meta is null or jsonb_typeof(image_meta)='object');
alter table studio_briefs add constraint studio_image_pair check((image_png is null)=(image_meta is null));
grant update(image_png,image_meta)on studio_briefs to wakeel_app;
