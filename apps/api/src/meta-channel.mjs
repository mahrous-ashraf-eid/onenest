// Meta (Facebook Page / Instagram) connector skeleton. Off by default. Server-side config only.
// Env: META_ENABLED=1, META_APP_SECRET, META_VERIFY_TOKEN, META_PAGE_TOKEN. Never launches ads or spends money.
import {createHmac,timingSafeEqual} from 'node:crypto';
export function metaStatus(env=process.env){
  const enabled=env.META_ENABLED==='1',miss=['META_APP_SECRET','META_VERIFY_TOKEN','META_PAGE_TOKEN'].filter(k=>!(env[k]||'').trim());
  return{enabled,configured:!miss.length,ready:enabled&&!miss.length,missing:miss};
}
// Webhook subscription handshake (GET). Returns the challenge only when ready and the token matches.
export function metaVerify(q,env=process.env){
  if(!metaStatus(env).ready)return{ok:false,status:404};
  const a=Buffer.from(String(q['hub.verify_token']||'')),b=Buffer.from(env.META_VERIFY_TOKEN);
  if(q['hub.mode']==='subscribe'&&a.length===b.length&&timingSafeEqual(a,b))return{ok:true,status:200,body:String(q['hub.challenge']||'').slice(0,100)};
  return{ok:false,status:403};
}
// Signature check for incoming webhook bodies (X-Hub-Signature-256) on the raw body.
export function metaSignatureOk(raw,header,env=process.env){
  if(!metaStatus(env).ready||typeof header!=='string'||!header.startsWith('sha256='))return false;
  const exp=createHmac('sha256',env.META_APP_SECRET).update(raw).digest('hex'),got=header.slice(7);
  return exp.length===got.length&&timingSafeEqual(Buffer.from(exp),Buffer.from(got));
}
