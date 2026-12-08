// Write-only encrypted handoff. Key supplied explicitly by reviewed caller.
// No key loading, decrypt/export/read API, network or production/default wiring.
import{createCipheriv,randomBytes}from'node:crypto';
export function connectorEncryptedQuarantine({key,keyVersion,store}={}){
 if(!Buffer.isBuffer(key)||key.length!==32||typeof keyVersion!=='string'||! /^[A-Za-z0-9_-]{1,60}$/.test(keyVersion)||typeof store!=='function')throw Error('invalid-quarantine-config');
 const secret=Buffer.from(key);
 return async({response,flow,binding,tenantId,attemptId})=>{
  if(!['instagram-login','facebook-business'].includes(flow)||typeof binding!=='string'||!/^[0-9a-f]{64}$/.test(binding)||typeof tenantId!=='string'||!tenantId||!Number.isSafeInteger(attemptId)||attemptId<1)throw Error('invalid-quarantine-context');
  // Instagram's documented single exchange row is the only token shape supported.
  const token=flow==='instagram-login'&&response?.data?.length===1?response.data[0]?.access_token:null;
  if(typeof token!=='string'||token.length<8||token.length>16000||/[\s\x00-\x1f\x7f]/u.test(token))throw Error('unverifiable-exchange-token');
  const receiptId='q_'+randomBytes(16).toString('hex'),iv=randomBytes(12),aad=Buffer.from(JSON.stringify([tenantId,flow,binding,attemptId,keyVersion,receiptId]));
  const cipher=createCipheriv('aes-256-gcm',secret,iv);cipher.setAAD(aad);
  const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
  return store({attemptId,flow,binding,receiptId,keyVersion,envelope:{algorithm:'aes-256-gcm',iv:iv.toString('hex'),tag:cipher.getAuthTag().toString('hex'),ciphertext:ciphertext.toString('hex')}});
 };
}
