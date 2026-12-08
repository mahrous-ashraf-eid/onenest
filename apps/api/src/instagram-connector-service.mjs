// Inactive assembled service. Explicit offline dependencies only, no HTTP wiring.
import{connectorAuthCoordinator}from'./connector-auth.mjs';
import{connectorEncryptedQuarantine}from'./connector-quarantine.mjs';
import{correlateInstagramLoginReceipt}from'./instagram-login-receipt.mjs';
import{preparedConnectorAuthorization}from'./connector-authorization-plan.mjs';
import{connectorAuthBinding}from'./connector-auth-contract.mjs';
import{withCtx}from'./db.mjs';
export function instagramConnectorService({repo,config,key,keyVersion,keyProvider=null,custodyBroker=null,exchange,profile}={}){
 config=structuredClone(config);
 if(config?.flow!=='instagram-login'||typeof exchange!=='function'||typeof profile!=='function')throw Error('invalid-instagram-service-config');
 preparedConnectorAuthorization(config,'0'.repeat(64));
 if(keyProvider!==null&&(key!==undefined||keyVersion!==undefined||typeof keyProvider.current!=='function'||typeof keyProvider.resolve!=='function'))throw Error('invalid-key-provider');
 if(keyProvider===null){if(!Buffer.isBuffer(key))throw Error('invalid-quarantine-config');key=Buffer.from(key);}
 const validateKey=entry=>{if(!entry||!Buffer.isBuffer(entry.key)||entry.key.length!==32||typeof entry.keyVersion!=='string'||!/^[A-Za-z0-9_-]{1,60}$/.test(entry.keyVersion))throw Error('invalid-key-provider');return{key:Buffer.from(entry.key),keyVersion:entry.keyVersion};};
 const currentKey=async()=>validateKey(keyProvider?await keyProvider.current():{key,keyVersion});
 const adapters=async(user,tenantId)=>{
  const selected=await currentKey();let candidate=null;
  const encrypt=connectorEncryptedQuarantine({...selected,store:async x=>withCtx(repo.app,repo.tc(user,tenantId),async c=>{
   const stored=(await c.query('select store_connector_quarantine($1,$2,$3,$4,$5,$6) result',[x.attemptId,x.flow,x.binding,x.receiptId,x.keyVersion,x.envelope])).rows[0].result;
   if(stored?.stored!==true||stored.receiptId!==x.receiptId)throw Error('custody-write-unverified');
   const saved=(await c.query('select store_connector_account_candidate_v2($1,$2,$3,$4,$5,$6,$7,$8) result',[x.attemptId,x.flow,x.binding,x.receiptId,candidate?.appScopedSubject,candidate?.professionalAccountId,JSON.stringify(candidate?.grantedPermissions),JSON.stringify(candidate?.lifecycle??null)])).rows[0].result;
   if(saved?.candidateStored!==true)throw Error('account-candidate-unverified');
   const finished=(await c.query('select finish_connector_exchange($1,$2,$3,$4,$5) result',[x.attemptId,x.flow,x.binding,'quarantined',x.receiptId])).rows[0].result;
   if(finished?.phase!=='quarantined')throw Error('custody-finish-unverified');
   return{...stored,ledgerFinalized:true};
  })});
  return{exchange,quarantine:async input=>{
   const metadata=await profile({response:input.response,config:structuredClone(config),attemptId:input.attemptId});
   const correlation=correlateInstagramLoginReceipt({config,exchange:input.response,profile:metadata});
   if(correlation.state!=='correlated-metadata')throw Error('instagram-metadata-unverifiable');
   candidate={...correlation,lifecycle:input.response?.lifecycle??null};return encrypt(input);
  }};
 };
 // Validate key shape at construction; no key loading, persistence or export.
 if(!keyProvider)validateKey({key,keyVersion});
 const read=connectorAuthCoordinator(repo,config);
 const service={
  async authenticateCustody(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return{error:'invalid-attempt-id',custodyAuthenticated:false,connectionEstablished:false};
   try{
    if(typeof custodyBroker?.authenticate!=='function')throw Error();
    const result=await custodyBroker.authenticate({context:repo.tc(user,tenantId),tenantId,attemptId});
    return{attemptId,custodyAuthenticated:result?.attemptId===attemptId&&result?.custodyAuthenticated===true,connectionEstablished:false,providerVerified:false};
   }catch{return{attemptId,custodyAuthenticated:false,connectionEstablished:false,providerVerified:false};}
  },
  async review(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return{error:'invalid-attempt-id',connectionEstablished:false};
   const result=await service.candidate(user,tenantId,attemptId);if(result?.error)return{error:result.error,connectionEstablished:false};
   const c=result?.candidate;if(c?.state!=='correlated-candidate'||!/^\d{1,32}$/.test(c.appScopedSubject)||!/^\d{1,32}$/.test(c.professionalAccountId)||c.providerVerified!==false||c.connectionEstablished!==false||c.sendAuthorized!==false||!Array.isArray(c.grantedPermissions)||c.grantedPermissions.length<1||c.grantedPermissions.length>4||!c.grantedPermissions.includes('instagram_business_basic')||new Set(c.grantedPermissions).size!==c.grantedPermissions.length||c.grantedPermissions.some(p=>!['instagram_business_basic','instagram_business_manage_comments','instagram_business_manage_messages','instagram_business_content_publish'].includes(p)))throw Error('candidate-unverifiable');
   const auth=await service.authenticateCustody(user,tenantId,attemptId);
   const account={appScopedSubject:c.appScopedSubject,professionalAccountId:c.professionalAccountId,grantedPermissions:c.grantedPermissions.slice()};
   const l=c.lifecycle,tokenLifecycle=l?.state==='unverified-expiry-metadata'&&l.providerVerified===false&&l.connectionEstablished===false&&l.refreshAuthorized===false&&Number.isSafeInteger(l.receivedAt)&&l.receivedAt>=0&&l.receivedAt<=8640000000000000&&Number.isSafeInteger(l.expiresInSeconds)&&l.expiresInSeconds>0&&l.expiresInSeconds<=5184000?{state:l.state,receivedAt:l.receivedAt,expiresInSeconds:l.expiresInSeconds,expiryKnown:false}:{state:'not-recorded',expiryKnown:false};
   return{attemptId,state:'offline-review-only',account,tokenLifecycle,custodyAuthenticated:auth.custodyAuthenticated===true,providerVerified:false,connectionEstablished:false,sendAuthorized:false,readyForActivation:false,remaining:['provider-and-account-verification','owner-account-selection','isolated-custody-and-key-management','webhook-and-subscription-verification','worker-credential-binding','explicit-activation-authority']};
  },
  candidate:(user,tenantId,attemptId)=>withCtx(repo.app,repo.tc(user,tenantId),async c=>(await c.query('select connector_account_candidate($1,$2,$3) result',[attemptId,config.flow,connectorAuthBinding(config)])).rows[0].result),
  begin:(user,tenantId)=>read.preparedBegin(user,tenantId),
  cancel:(user,tenantId,id)=>read.cancel(user,tenantId,id),
  status:(user,tenantId,id)=>read.exchangeStatus(user,tenantId,id),
  recover:(user,tenantId,stateHash)=>withCtx(repo.app,repo.tc(user,tenantId),async c=>(await c.query('select recover_connector_callback($1,$2,$3) result',[stateHash,config.flow,connectorAuthBinding(config)])).rows[0].result),
  reconcile:(user,tenantId,id)=>read.reconcileQuarantine(user,tenantId,id),
  async complete(user,tenantId,search){
   let result;
   try{result=await connectorAuthCoordinator(repo,config,await adapters(user,tenantId)).completeToQuarantine(user,tenantId,search);}
   catch{return{status:'exchange-unresolved',retrySafe:false,connectionEstablished:false,providerVerified:false};}
   if(['uncertain','exchange-unresolved'].includes(result.status)&&Number.isSafeInteger(result.attemptId)){
    try{const recovered=await read.reconcileQuarantine(user,tenantId,result.attemptId);if(recovered.status==='quarantined')result=recovered;}catch{/* No resubmission on unavailable/ambiguous recovery. */}
   }
   return{...result,providerVerified:false,connectionEstablished:false};
  },
 };return Object.freeze(service);
}
