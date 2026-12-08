// Local coordinator input contract only. No provider, persistence or authority.
// Canonical fingerprinting belongs to PostgreSQL, not this JS serializer.
const fail=()=>{throw Object.assign(new Error('invalid fixture store intent'),{code:'invalid_store_intent'});};
const object=(v,keys)=>{if(!v||Array.isArray(v)||typeof v!=='object'||Object.keys(v).sort().join('|')!==[...keys].sort().join('|'))fail();};
const text=(v,max=200)=>{if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>max||/[\p{Cc}\p{Cf}]/u.test(v))fail();return v;};
const minor=v=>{if(!Number.isSafeInteger(v)||v<0||v>999999999)fail();return v;};
// Reject accessors/prototypes before reading values. No getter is invoked.
// This is a local JSON-shaped contract, not a sandbox for hostile JS Proxies.
function snapshot(v,depth=0){
if(depth>8)fail();
if(v===null||typeof v==='boolean')return v;
if(typeof v==='number'){if(!Number.isFinite(v))fail();return Object.is(v,-0)?0:v;}
if(typeof v==='string')return v.normalize('NFC');
if(typeof v!=='object')fail();
const array=Array.isArray(v);if(Object.getPrototypeOf(v)!==(array?Array.prototype:Object.prototype))fail();
const descriptors=Object.getOwnPropertyDescriptors(v);const out=array?[]:{};
if(Reflect.ownKeys(descriptors).some(k=>typeof k!=='string'))fail();
for(const [k,d]of Object.entries(descriptors)){if(array&&k==='length')continue;if(!Object.hasOwn(d,'value')||!d.enumerable)fail();if(array&&!/^(0|[1-9][0-9]*)$/.test(k))fail();Object.defineProperty(out,k,{value:snapshot(d.value,depth+1),enumerable:true,writable:true,configurable:true});}
if(array&&(out.length!==v.length||Object.keys(out).length!==out.length))fail();
return out;
}
const freeze=v=>{if(v&&typeof v==='object'){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;};
export function validateFixtureStoreEnvelope(value){
const input=snapshot(value);
object(input,['account','store','customer','cart','currency','rounding','shippingMinor','taxMinor','totalMinor','stockAuthority','consent']);
text(input.account);text(input.store);
object(input.customer,['name','phone','address']);text(input.customer.name,120);text(input.customer.address,1000);if(typeof input.customer.phone!=='string'||!/^\+[1-9][0-9]{6,14}$/.test(input.customer.phone))fail();
if(input.currency!=='EGP'||input.rounding!=='integer-minor-exact'||!['local','remote-store'].includes(input.stockAuthority)||!Array.isArray(input.cart)||input.cart.length<1||input.cart.length>100)fail();
const seen=new Set();let subtotal=0;
for(const line of input.cart){object(line,['product','quantity','unitMinor']);text(line.product);if(seen.has(line.product))fail();seen.add(line.product);if(!Number.isSafeInteger(line.quantity)||line.quantity<1||line.quantity>10000)fail();subtotal+=line.quantity*minor(line.unitMinor);if(!Number.isSafeInteger(subtotal)||subtotal>999999999)fail();}
const total=subtotal+minor(input.shippingMinor)+minor(input.taxMinor);if(total!==minor(input.totalMinor)||total>999999999)fail();
object(input.consent,['mode','version','reference','confirmed']);if(input.consent.mode!=='harness-fixture'||input.consent.confirmed!==true)fail();text(input.consent.version,80);text(input.consent.reference,120);
// Strict single-line address for this fixture only; live multiline intake undecided.
// Preserve ordered lines; canonical NFC and positive zero before DB encoding.
return freeze(input);
}
