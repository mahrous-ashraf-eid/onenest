// Server-side inactive coordinator, opt-in non-production HTTP routes only.
// Constructor input must come from reviewed server configuration, never a request.
import{connectorAuthBinding,parseConnectorCallback}from'./connector-auth-contract.mjs';
import{preparedConnectorAuthorization}from'./connector-authorization-plan.mjs';
import{withCtx}from'./db.mjs';
export function connectorAuthCoordinator(repo,config,offlineAdapters=null){
 // Snapshot reviewed configuration so later caller mutation cannot change the
 // authorization URL while retaining the earlier attempt binding.
 config=structuredClone(config);
 const flow=config.flow,binding=connectorAuthBinding(config);
 const run=(user,tenantId,sql,values)=>withCtx(repo.app,repo.tc(user,tenantId),async c=>(await c.query(sql,values)).rows[0].result);
 return Object.freeze({
  cleanup(user,tenantId){return run(user,tenantId,'select cleanup_connector_auth_attempts() result',[]);},
  async preparedBegin(user,tenantId){
   // Validate before creating a pending attempt. No navigation or provider IO.
   preparedConnectorAuthorization(config,'0'.repeat(64));
   const attempt=await run(user,tenantId,'select begin_connector_auth($1,$2) result',[flow,binding]);
   if(attempt?.error)return attempt;
   if(typeof attempt?.state!=='string')return{error:'auth-attempt-unverified',connectionEstablished:false};
   return{...attempt,authorization:preparedConnectorAuthorization(config,attempt.state)};
  },
  begin(user,tenantId){return run(user,tenantId,'select begin_connector_auth($1,$2) result',[flow,binding]);},
  reconcileQuarantine(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return Promise.resolve({error:'invalid-attempt-id'});
   return run(user,tenantId,'select reconcile_connector_quarantine($1,$2,$3) result',[attemptId,flow,binding]);
  },
  exchangeStatus(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return Promise.resolve({error:'invalid-attempt-id'});
   return run(user,tenantId,'select connector_exchange_status($1,$2,$3) result',[attemptId,flow,binding]);
  },
  async completeToQuarantine(user,tenantId,search){
   // Explicit injected offline adapter contract. No route or production wiring.
   if(!offlineAdapters||typeof offlineAdapters.exchange!=='function'||typeof offlineAdapters.quarantine!=='function')return{error:'exchange-disabled',connectionEstablished:false};
   const callback=parseConnectorCallback(search);
   const claimed=await withCtx(repo.app,repo.tc(user,tenantId),async c=>{
    const claim=(await c.query('select record_connector_callback($1,$2,$3,$4) result',[callback.state,flow,binding,callback.denied?'denied':'code-received'])).rows[0].result;
    if(claim?.error)return claim;
    if(claim?.claimed!==true)throw Error('auth-claim-unverified');
    if(!callback.denied){
     const start=(await c.query('select start_connector_exchange($1,$2,$3) result',[claim.attemptId,flow,binding])).rows[0].result;
     if(start?.started!==true)throw Error('exchange-start-unverified');
    }
    return claim;
   });
   if(claimed?.error)return claimed;
   if(callback.denied)return{attemptId:claimed.attemptId,status:'denied',connectionEstablished:false};
   const attemptId=claimed.attemptId;
   let phase='uncertain',receipt=null;
   try{
    // Tokens stay within the injected exchange -> quarantine handoff. Never return them.
    const response=await offlineAdapters.exchange({code:callback.code,config:structuredClone(config),attemptId});
    const stored=await offlineAdapters.quarantine({response,flow,binding,tenantId,attemptId});
    if(stored?.stored===true&&typeof stored.receiptId==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(stored.receiptId)){
     phase='quarantined';receipt=stored.receiptId;
     if(stored.ledgerFinalized===true){
      const current=await run(user,tenantId,'select connector_exchange_status($1,$2,$3) result',[attemptId,flow,binding]);
      if(current?.phase==='quarantined'&&current.quarantineReceipt===receipt)return{attemptId,status:'quarantined',connectionEstablished:false,retrySafe:false};
     }
    }
   }catch{ /* Unknown exchange/custody outcomes are never automatically retried. */ }
   try{
    const finished=await run(user,tenantId,'select finish_connector_exchange($1,$2,$3,$4,$5) result',[attemptId,flow,binding,phase,receipt]);
    if(finished?.phase===phase)return{attemptId,status:phase,connectionEstablished:false,retrySafe:false};
   }catch{ /* Durable in-flight phase remains recoverable, without code replay. */ }
   return{attemptId,status:'exchange-unresolved',connectionEstablished:false,retrySafe:false};
  },
  cancel(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return Promise.resolve({error:'invalid-attempt-id'});
   return run(user,tenantId,'select cancel_connector_auth($1,$2,$3) result',[attemptId,flow,binding]);
  },
  status(user,tenantId,attemptId){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return Promise.resolve({error:'invalid-attempt-id'});
   return run(user,tenantId,'select connector_callback_status($1,$2,$3) result',[attemptId,flow,binding]);
  },
  async complete(user,tenantId,search){
   const callback=parseConnectorCallback(search);
   const result=await run(user,tenantId,'select record_connector_callback($1,$2,$3,$4) result',[callback.state,flow,binding,callback.denied?'denied':'code-received']);
   if(result?.error)return result;
   if(result?.claimed!==true)return{error:'auth-claim-unverified',connectionEstablished:false};
   // Consumption is final, even on cancellation. No code exchange and no retry.
   return{attemptId:result.attemptId,status:callback.denied?'denied':'exchange-not-implemented',connectionEstablished:false};
  },
 });
}
