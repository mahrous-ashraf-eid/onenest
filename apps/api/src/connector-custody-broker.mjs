// Explicit broker boundary, no default pool/key source or HTTP/RPC listener.
import{createDecipheriv}from'node:crypto';
import{connectorAuthBinding}from'./connector-auth-contract.mjs';
import{withCtx}from'./db.mjs';
export function connectorCustodyBroker({pool,keyProvider,config}={}){
 if(typeof pool?.connect!=='function'||typeof keyProvider?.resolve!=='function')throw Error('invalid-custody-broker');
 config=structuredClone(config);connectorAuthBinding(config);
 const validateKey=entry=>{if(!entry||!Buffer.isBuffer(entry.key)||entry.key.length!==32||typeof entry.keyVersion!=='string'||!/^[A-Za-z0-9_-]{1,60}$/.test(entry.keyVersion))throw Error('invalid-key-provider');return{key:Buffer.from(entry.key),keyVersion:entry.keyVersion};};
 return Object.freeze({
  async authenticate({context,tenantId,attemptId}){
   if(!Number.isSafeInteger(attemptId)||attemptId<1)return{error:'invalid-attempt-id',custodyAuthenticated:false,connectionEstablished:false};
   try{
    const row=await withCtx(pool,context,async c=>(await c.query('select connector_quarantine_envelope($1,$2,$3) result',[attemptId,config.flow,connectorAuthBinding(config)])).rows[0].result);
    if(row?.error)throw Error();
    const entry=validateKey(await keyProvider.resolve(row.keyVersion));
    if(entry.keyVersion!==row.keyVersion||row.tenantId!==tenantId||row.flow!==config.flow||row.binding!==connectorAuthBinding(config)||row.attemptId!==attemptId)throw Error();
    const e=row.envelope;if(e?.algorithm!=='aes-256-gcm')throw Error();
    const decipher=createDecipheriv('aes-256-gcm',entry.key,Buffer.from(e.iv,'hex'));
    decipher.setAAD(Buffer.from(JSON.stringify([tenantId,config.flow,row.binding,attemptId,row.keyVersion,row.receiptId])));decipher.setAuthTag(Buffer.from(e.tag,'hex'));
    const bytes=Buffer.concat([decipher.update(Buffer.from(e.ciphertext,'hex')),decipher.final()]);
    try{if(bytes.length<8||bytes.length>16000||/[\s\x00-\x1f\x7f]/u.test(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))throw Error();}finally{bytes.fill(0);entry.key.fill(0);}
    return{attemptId,custodyAuthenticated:true,connectionEstablished:false,providerVerified:false};
   }catch{return{attemptId,custodyAuthenticated:false,connectionEstablished:false,providerVerified:false};}
  },
 });
}
