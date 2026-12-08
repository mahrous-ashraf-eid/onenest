// Protocol preparation only. No fetch, token, endpoint, retry or provider execution.
import{validateFixtureStoreEnvelope}from'../store-attempt-envelope.mjs';
const invalid=code=>{throw Object.assign(new Error(code),{code});};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const money=n=>(Math.floor(n/100)+'.'+String(n%100).padStart(2,'0'));
export const SHOPIFY_ORDER_CAPABILITIES=Object.freeze({provider:'shopify',transportEnabled:false,automaticCreateRetry:false,idempotentCreateVerified:false,referenceLookupVerified:false,apiVersion:'2026-10'});
export const SHOPIFY_CREATE_ORDER_QUERY='mutation OneNestCreateOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) { orderCreate(order: $order, options: $options) { order { id displayFinancialStatus totalPriceSet { shopMoney { amount currencyCode } } customAttributes { key value } } userErrors { field message } } }';
export function prepareShopifyFixtureOrder(serialized){
 if(typeof serialized!=='string'||serialized.length>150000)invalid('json_input_required');
 let parsed;try{parsed=JSON.parse(serialized);}catch{invalid('json_input_required');}
 if(!parsed||Array.isArray(parsed)||Object.keys(parsed).sort().join('|')!=='address|envelope|intent|variants')invalid('invalid_mapping_keys');
 const{intent,envelope,variants,address}=parsed;
 const e=validateFixtureStoreEnvelope(envelope);
 if(typeof intent!=='string'||!uuid.test(intent))invalid('invalid_intent');
 // Nonzero tax needs verified tax title/rate/allocation. Never invent tax policy.
 if(e.taxMinor!==0)invalid('shopify_tax_mapping_required');
 if(e.stockAuthority!=='remote-store')invalid('shopify_remote_stock_required');
 if(!variants||Array.isArray(variants)||Object.keys(variants).sort().join('|')!==e.cart.map(x=>x.product).sort().join('|'))invalid('shopify_variant_mapping_required');
 const ids=e.cart.map(x=>variants[x.product]);if(ids.some(x=>typeof x!=='string'||!/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]*$/.test(x))||new Set(ids).size!==ids.length)invalid('shopify_variant_mapping_required');
 // The flat customer address cannot safely be parsed into provider geography.
 // Require reviewed structured fields, plus exact source name/address binding.
 const keys=['firstName','lastName','address1','city','countryCode','zip'];
 if(!address||Array.isArray(address)||Object.keys(address).sort().join('|')!==keys.sort().join('|')||Object.values(address).some(x=>typeof x!=='string'||!x.trim()||x!==x.trim()||/[\p{Cc}\p{Cf}]/u.test(x))||address.firstName+' '+address.lastName!==e.customer.name||address.address1!==e.customer.address||!/^[A-Z]{2}$/.test(address.countryCode))invalid('shopify_structured_address_required');
 return {capabilities:SHOPIFY_ORDER_CAPABILITIES,executionAuthorized:false,query:SHOPIFY_CREATE_ORDER_QUERY,variables:{order:{currency:'EGP',financialStatus:'PENDING',phone:e.customer.phone,shippingAddress:{...address,phone:e.customer.phone},sourceIdentifier:intent,customAttributes:[{key:'onenest_intent',value:intent}],lineItems:e.cart.map(x=>({variantId:variants[x.product],quantity:x.quantity,priceSet:{shopMoney:{amount:money(x.unitMinor),currencyCode:'EGP'}},requiresShipping:true})),shippingLines:[{title:'Reviewed shipping',priceSet:{shopMoney:{amount:money(e.shippingMinor),currencyCode:'EGP'}}}]},options:{inventoryBehaviour:'DECREMENT_OBEYING_POLICY',sendReceipt:false,sendFulfillmentReceipt:false}}};
}
// Parsing a provider-shaped payload cannot authenticate its origin/account/intent.
// A later signed receipt bridge must bind those before any durable confirmation.
export function inspectShopifyOrderCreateResponse(body){
 const payload=body?.data?.orderCreate;
 if(body?.errors?.length||!payload||!Array.isArray(payload.userErrors))return{state:'uncertain',retrySafe:false};
 if(payload.userErrors.length)return{state:'uncertain',retrySafe:false,hasUserErrors:true};
 if(typeof payload.order?.id!=='string'||!/^gid:\/\/shopify\/Order\/[1-9][0-9]*$/.test(payload.order.id))return{state:'uncertain',retrySafe:false};
 return{state:'unverified-provider-response',providerOrderId:payload.order.id,payment:'unknown',retrySafe:false,receiptVerified:false};
}
