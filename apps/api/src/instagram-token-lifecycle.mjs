// Disconnected Instagram Login metadata only. No OAuth refresh_token assumption,
// HTTP, token persistence/return, credential read, timer or execution authority.
const invalid=()=>({state:'unverifiable',refreshAuthorized:false,connectionEstablished:false});
const stamp=x=>Number.isSafeInteger(x)&&x>=0&&x<=8640000000000000;
export function inspectInstagramLongLivedReceipt(input){
 const{body,receivedAt}=input||{};
 if(!body||typeof body!=='object'||Array.isArray(body)||!stamp(receivedAt)||body.token_type!=='bearer'||!Number.isSafeInteger(body.expires_in)||body.expires_in<=0||body.expires_in>60*86400)return invalid();
 // Do not derive expiry from receipt time: transport delay can overestimate it.
 return{state:'unverified-expiry-metadata',receivedAt,expiresInSeconds:body.expires_in,providerVerified:false,refreshAuthorized:false,connectionEstablished:false};
}
export function instagramRefreshEligibility(input){
 const{issuedAt,expiresAt,now,grantedPermissions}=input||{};
 if(!stamp(issuedAt)||!stamp(expiresAt)||!stamp(now)||issuedAt>now||expiresAt<=issuedAt||!Array.isArray(grantedPermissions)||grantedPermissions.some(p=>typeof p!=='string')||new Set(grantedPermissions).size!==grantedPermissions.length)return invalid();
 if(now>=expiresAt)return{state:'reauthorization-required',reason:'expired',refreshAuthorized:false,connectionEstablished:false};
 if(!grantedPermissions.includes('instagram_business_basic'))return{state:'reauthorization-required',reason:'basic-permission-missing',refreshAuthorized:false,connectionEstablished:false};
 if(now-issuedAt<86400000)return{state:'too-early',eligibleAt:issuedAt+86400000,refreshAuthorized:false,connectionEstablished:false};
 return{state:'refresh-eligible-metadata',refreshAuthorized:false,connectionEstablished:false};
}
