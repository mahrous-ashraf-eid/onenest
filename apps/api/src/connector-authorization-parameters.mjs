const instagramScopes=new Set(['instagram_business_basic','instagram_business_manage_comments','instagram_business_manage_messages','instagram_business_content_publish']);
export function authorizationParameters(config){
 const a=config?.authorization;
 if(!a||typeof a!=='object'||Array.isArray(a))throw Error('authorization-not-configured');
 if(config.flow==='facebook-business'){
  if(Object.keys(a).sort().join(',')!=='apiVersion,configurationId'||typeof a.configurationId!=='string'||!/^\d{1,32}$/.test(a.configurationId)||typeof a.apiVersion!=='string'||!/^v\d{1,3}\.0$/.test(a.apiVersion))throw Error('invalid-authorization-config');
  return{endpoint:'https://www.facebook.com/'+a.apiVersion+'/dialog/oauth',parameters:{config_id:a.configurationId}};
 }
 if(config.flow==='instagram-login'){
  if(Object.keys(a).join(',')!=='scopes'||!Array.isArray(a.scopes)||!a.scopes.length||a.scopes.length>4||new Set(a.scopes).size!==a.scopes.length||!a.scopes.includes('instagram_business_basic')||a.scopes.some(s=>!instagramScopes.has(s)))throw Error('invalid-authorization-config');
  return{endpoint:'https://www.instagram.com/oauth/authorize',parameters:{scope:[...a.scopes].sort().join(',')}};
 }
 throw Error('invalid-authorization-flow');
}
