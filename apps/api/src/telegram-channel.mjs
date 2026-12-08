// Telegram alerts channel. Server-side config only, off by default, never reads a token from a request.
// Env: TELEGRAM_ENABLED=1, TELEGRAM_BOT_TOKEN (from @BotFather), TELEGRAM_CHAT_ID (numeric id of the owner chat).
const TOKEN_RE=/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/,CHAT_RE=/^-?\d{4,16}$/;
export function telegramStatus(env=process.env){
  const enabled=env.TELEGRAM_ENABLED==='1',tokenOk=TOKEN_RE.test(env.TELEGRAM_BOT_TOKEN||''),chatOk=CHAT_RE.test(env.TELEGRAM_CHAT_ID||'');
  return{enabled,configured:tokenOk&&chatOk,ready:enabled&&tokenOk&&chatOk,missing:[!tokenOk&&'TELEGRAM_BOT_TOKEN',!chatOk&&'TELEGRAM_CHAT_ID'].filter(Boolean)};
}
const clean=(s,token)=>String(s||'').split(token||'\u0000').join('***').slice(0,200);
export async function sendTelegram(text,{env=process.env,fetchImpl=globalThis.fetch,timeoutMs=8000}={}){
  const st=telegramStatus(env);if(!st.ready)return{ok:false,sent:false,reason:st.enabled?'not_configured':'disabled'};
  if(typeof text!=='string'||!text.trim())return{ok:false,sent:false,reason:'empty'};
  const token=env.TELEGRAM_BOT_TOKEN,ctl=new AbortController(),tm=setTimeout(()=>ctl.abort(),timeoutMs);
  try{
    const r=await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},signal:ctl.signal,body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:text.slice(0,4000),disable_web_page_preview:true})});
    const j=await r.json().catch(()=>({}));
    return r.ok&&j.ok?{ok:true,sent:true}:{ok:false,sent:false,reason:'telegram_rejected',status:r.status,detail:clean(j.description,token)};
  }catch(e){return{ok:false,sent:false,reason:'network',detail:clean(e.message,token)};}
  finally{clearTimeout(tm);}
}
