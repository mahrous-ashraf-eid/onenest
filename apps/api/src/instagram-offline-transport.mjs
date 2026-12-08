// Explicit injected transport only. No default fetch, credentials lookup or route wiring.
import{authorizationParameters}from'./connector-authorization-parameters.mjs';
import{inspectInstagramLongLivedReceipt}from'./instagram-token-lifecycle.mjs';
import{instagramConnectorService}from'./instagram-connector-service.mjs';
const EXCHANGE='https://api.instagram.com/oauth/access_token';
const PROFILE='https://graph.instagram.com/v27.0/me';
export function instagramTransportService({repo,config,key,keyVersion,keyProvider=null,custodyBroker=null,appSecret,request,longLived=false,now=Date.now,timeoutMs=8000}={}){
 if(typeof longLived!=='boolean'||typeof now!=='function')throw Error('invalid-instagram-transport-config');
 if(typeof appSecret!=='string'||appSecret.length<8||appSecret.length>4096||/[\s\x00-\x1f\x7f]/u.test(appSecret)||typeof request!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw Error('invalid-instagram-transport-config');
 async function json(url,init){
  const controller=new AbortController();let timer;
  try{
   return await Promise.race([(async()=>{
    const response=await request(url,{...init,redirect:'error',cache:'no-store',credentials:'omit',signal:controller.signal});
    if(!response||response.status!==200||response.redirected||response.url&&response.url!==url||typeof response.headers?.get!=='function'||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')||typeof response.body?.getReader!=='function')throw Error();
    const reader=response.body.getReader(),chunks=[];let size=0;
    try{for(;;){const{done,value}=await reader.read();if(done)break;if(!(value instanceof Uint8Array)||(size+=value.byteLength)>65536)throw Error();chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
   })(),new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error());},timeoutMs);})]);
  }catch{controller.abort();throw Error('instagram-transport-unverifiable');}finally{clearTimeout(timer);}
 }
 return instagramConnectorService({repo,config,key,keyVersion,keyProvider,custodyBroker,
  exchange:async({code,config:bound})=>{
   const form=new FormData();for(const[k,v]of Object.entries({client_id:bound.clientId,client_secret:appSecret,grant_type:'authorization_code',redirect_uri:bound.redirectUri,code}))form.set(k,v);
   const short=await json(EXCHANGE,{method:'POST',body:form});
   if(!longLived)return short;
   const row=Array.isArray(short?.data)&&short.data.length===1?short.data[0]:null;
   if(typeof row?.access_token!=='string'||row.access_token.length<8||row.access_token.length>16000||/[\s\x00-\x1f\x7f]/u.test(row.access_token))throw Error('instagram-transport-unverifiable');
   const permissions=typeof row.permissions==='string'?row.permissions.split(','):[];
   if(typeof row.user_id!=='string'||!/^\d{1,32}$/.test(row.user_id)||permissions.length<1||permissions.length>4||new Set(permissions).size!==permissions.length||permissions.some(p=>!['instagram_business_basic','instagram_business_manage_comments','instagram_business_manage_messages','instagram_business_content_publish'].includes(p))||authorizationParameters(bound).parameters.scope.split(',').some(p=>!permissions.includes(p)))throw Error('instagram-transport-unverifiable');
   const url=new URL('https://graph.instagram.com/access_token');url.searchParams.set('grant_type','ig_exchange_token');url.searchParams.set('client_secret',appSecret);url.searchParams.set('access_token',row.access_token);
   const body=await json(url.href,{method:'GET'}),metadata=inspectInstagramLongLivedReceipt({body,receivedAt:now()});
   if(metadata.state!=='unverified-expiry-metadata'||typeof body.access_token!=='string'||body.access_token.length<8||body.access_token.length>16000||/[\s\x00-\x1f\x7f]/u.test(body.access_token))throw Error('instagram-transport-unverifiable');
   return{data:[{...row,access_token:body.access_token}],lifecycle:metadata};
  },
  profile:async({response})=>{
   const token=Array.isArray(response?.data)&&response.data.length===1?response.data[0]?.access_token:null;
   if(typeof token!=='string'||token.length<8||token.length>16000||/[\s\x00-\x1f\x7f]/u.test(token))throw Error('instagram-transport-unverifiable');
   const url=new URL(PROFILE);url.searchParams.set('fields','id,user_id');url.searchParams.set('access_token',token);
   return json(url.href,{method:'GET'});
  },
 });
}
