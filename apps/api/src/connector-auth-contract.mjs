// Inactive authorization-code callback contract. No endpoints, exchange or tokens.
import{createHash}from'node:crypto';
import{authorizationParameters}from'./connector-authorization-parameters.mjs';
const flows=new Set(['facebook-business','instagram-login']);
export function connectorAuthBinding(config){
 if(!config||!flows.has(config.flow)||typeof config.clientId!=='string'||!/^\d{1,32}$/.test(config.clientId)||typeof config.redirectUri!=='string'||config.redirectUri.length>2000)throw Error('invalid-auth-config');
 const u=new URL(config.redirectUri);
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.href!==config.redirectUri)throw Error('invalid-redirect-config');
 // Distinct callback per flow prevents a response choosing its own issuer.
 if(u.pathname!=='/connect/callback/'+config.flow)throw Error('invalid-redirect-config');
 if(typeof config.configurationRevision!=='string'||!/^[-a-zA-Z0-9._]{1,80}$/.test(config.configurationRevision))throw Error('invalid-auth-config');
 const identity=[config.flow,config.clientId,config.redirectUri,config.configurationRevision];
 if(config.authorization!==undefined)identity.push(authorizationParameters(config));
 return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
export function parseConnectorCallback(search){
 if(typeof search!=='string'||search.length>16384)throw Error('invalid-auth-response');
 try{decodeURIComponent(search.replaceAll('+',' '));}catch{throw Error('invalid-auth-response');}
 const params=new URLSearchParams(search),state=params.get('state');
 for(const key of params.keys())if(!['state','code','error','error_reason','error_description'].includes(key))throw Error('invalid-auth-response');
 for(const key of ['state','code','error','error_reason','error_description'])if(params.getAll(key).length>1)throw Error('invalid-auth-response');
 if(!state||!/^[0-9a-f]{64}$/.test(state))throw Error('invalid-auth-response');
 const code=params.get('code'),error=params.get('error');
 if(params.has('code')===params.has('error')||(!code&&!error))throw Error('invalid-auth-response');
 if(error){if(error!=='access_denied')throw Error('invalid-auth-response');return{state,denied:true};}
 if(params.has('error_reason')||params.has('error_description')||code.length>4096||/[\s\x00-\x1f\x7f]/u.test(code))throw Error('invalid-auth-response');
 return{state,code,denied:false};
}
