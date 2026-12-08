-- A scalar fallback query always returns one row, so FOUND alone cannot validate a tariff.
do $$declare d text;old text:='if not found then
    return json_build_object(''error'', ''محافظة غير مدعومة للشحن حاليًا'');';begin
 d:=pg_get_functiondef('channel_order_create(text,integer,text,text,text,text,text,text,text,text,text,text,text)'::regprocedure);
 if position(old in d)=0 then raise exception 'shipping missing-value contract changed';end if;
 execute replace(d,old,'if v_ship is null then
    return json_build_object(''error'', ''محافظة غير مدعومة للشحن حاليًا'');');
end $$;
