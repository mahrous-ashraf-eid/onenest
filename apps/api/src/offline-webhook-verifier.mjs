// Offline behavioral adapter only. Not imported/wired by runtime routes.
// Resolver is trusted and explicitly injected. This is not isolated custody.
import {createHmac,timingSafeEqual} from 'node:crypto';
const purposes=new Set(['meta-delivery','store-delivery']);
const denied=reason=>({state:'denied',verified:false,reason});
const unavailable=()=>({state:'unavailable',verified:false,reason:'resolver-unavailable'});
export function offlineWebhookVerifier({resolve}={}) {
  if(typeof resolve!=='function')throw new TypeError('invalid-verifier-resolver');
  return async function verify(input) {
    let purpose,channelId,signature,body;
    try {
      ({purpose,channelId,signature}=input??{});
      if(!purposes.has(purpose)||typeof channelId!=='string'||!/^[a-z0-9_]{1,40}$/.test(channelId)||!Buffer.isBuffer(input?.body)||input.body.length===0||input.body.length>100*1024)return denied('invalid-input');
      body=Buffer.from(input.body); // Copy before the first await.
      new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body);
      if(typeof signature!=='string'||!/^sha256=[0-9a-f]{64}$/.test(signature)){body.fill(0);return denied('mismatch');}
    } catch {body?.fill(0);return denied('invalid-input');}
    let key;
    try {
      const row=await resolve(Object.freeze({purpose,channelId}));
      if(row===null)return denied('not-current');
      if(!row||row.purpose!==purpose||row.channelId!==channelId||typeof row.revision!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.revision)||typeof row.secret!=='string'||row.secret.includes('\0')||[...row.secret].length<16||[...row.secret].length>200)return unavailable();
      const revision=row.revision;
      key=Buffer.from(row.secret,'utf8');
      const expected=Buffer.from('sha256='+createHmac('sha256',key).update(body).digest('hex'));
      const supplied=Buffer.from(signature);
      if(expected.length!==supplied.length||!timingSafeEqual(expected,supplied))return denied('mismatch');
      return {state:'verified',verified:true,purpose,channelId,configRevision:revision};
    } catch {return unavailable();}
    finally {key?.fill(0);body?.fill(0);}
  };
}
