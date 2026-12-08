// Prepared authorization request only. No navigation, HTTP, code exchange or tokens.
// Server configuration only; never merge request input into this object.
import{connectorAuthBinding}from'./connector-auth-contract.mjs';
import{authorizationParameters}from'./connector-authorization-parameters.mjs';
export function preparedConnectorAuthorization(config,state){
 const binding=connectorAuthBinding(config),plan=authorizationParameters(config);
 if(typeof state!=='string'||! /^[0-9a-f]{64}$/.test(state))throw Error('invalid-authorization-state');
 const url=new URL(plan.endpoint);
 for(const [key,value]of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',state,...plan.parameters}))url.searchParams.set(key,value);
 return Object.freeze({url:url.href,binding,connectionEstablished:false,exchangeImplemented:false});
}
