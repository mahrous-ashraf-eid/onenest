// Metadata-only contract for disconnected synthetic provider receipts.
// No network, token return, custody, persistence, account grant or activation.
import{authorizationParameters}from'./connector-authorization-parameters.mjs';
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const id=v=>typeof v==='string'&&/^\d{1,32}$/.test(v);
const denied=()=>({state:'unverifiable',connectionEstablished:false,sendAuthorized:false});
export function correlateInstagramLoginReceipt(input){
 try{
  const{config,exchange,profile}=input||{};
  if(config?.flow!=='instagram-login')return denied();
  const required=authorizationParameters(config).parameters.scope.split(',');
  // Require the documented single-row envelopes, never pick a convenient row.
  if(!plain(exchange)||!Array.isArray(exchange.data)||exchange.data.length!==1||!plain(exchange.data[0])||!plain(profile)||!Array.isArray(profile.data)||profile.data.length!==1||!plain(profile.data[0]))return denied();
  const e=exchange.data[0],p=profile.data[0];
  if(!id(e.user_id)||!id(p.id)||!id(p.user_id)||e.user_id!==p.id||typeof e.permissions!=='string'||e.permissions.length>2000)return denied();
  const permissions=e.permissions.split(',');
  if(permissions.some(x=>!/^instagram_business_[a-z_]+$/.test(x))||new Set(permissions).size!==permissions.length||required.some(x=>!permissions.includes(x)))return denied();
  // id and user_id occupy distinct namespaces, even if values happen to match.
  return{state:'correlated-metadata',flow:'instagram-login',appScopedSubject:p.id,professionalAccountId:p.user_id,grantedPermissions:permissions.slice().sort(),connectionEstablished:false,sendAuthorized:false,providerVerified:false};
 }catch{return denied();}
}
