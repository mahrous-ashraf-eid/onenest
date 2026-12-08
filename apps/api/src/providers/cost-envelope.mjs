// Exact provider-cost arithmetic. No wallet, DB, permission or spend operation.
// Callers must lock durable reservations and verify live rate/grant provenance.
// Amount strings are in provider-defined units at explicit scale, not credits.
const MAX = 9223372036854775807n;
function units(v) {
 if(typeof v!=='string'||! /^(0|[1-9]\d{0,18})$/.test(v))throw new TypeError('invalid-integer-amount');
 const n=BigInt(v);if(n>MAX)throw new RangeError('amount-overflow');return n;
}
function basis(b) {
 if(!b||typeof b!=='object'||Array.isArray(b)||typeof b.currency!=='string'||!/^[A-Z]{3}$/.test(b.currency)
  ||!Number.isInteger(b.scale)||b.scale<0||b.scale>9)throw new TypeError('invalid-cost-basis');
 return b;
}
function same(a,b){basis(a);basis(b);if(a.currency!==b.currency||a.scale!==b.scale)throw new TypeError('mixed-cost-basis');}
const safe = n=>{if(n<0n||n>MAX)throw new RangeError('amount-overflow');return n.toString();};

// Reserve against exact approved maximum, not an inferred average/free tier.
// Required provenance references are identifiers, not proof of a provider quote.
export function reservationMath({budget,quote,now}) {
 same(budget,quote);
 if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(quote.validUntil)||quote.validUntil<=now
  ||typeof quote.rateEvidenceId!=='string'||!quote.rateEvidenceId.trim()
  ||quote.maximumKnown!==true)throw new TypeError('unverified-cost-maximum');
 const cap=units(budget.cap),spent=units(budget.spent),reserved=units(budget.reserved),maximum=units(quote.maximum);
 const used=spent+reserved;
 if(used>MAX)throw new RangeError('amount-overflow');
 if(used>cap)return {fits:false,reason:'budget-already-exceeded',remaining:'0'};
 if(maximum>cap-used)return {fits:false,reason:'cap',remaining:(cap-used).toString()};
 return {fits:true,nextReserved:safe(reserved+maximum),remaining:safe(cap-used-maximum),currency:budget.currency,scale:budget.scale};
}

// UNKNOWN never releases a reservation. An accepted response alone has no price.
// A final trustworthy settlement can be above reservation, report rather than clip.
export function settlementMath({budget,reservation,outcome,actual=null,verifiedNoCharge=false}) {
 same(budget,reservation);
 const cap=units(budget.cap),spent=units(budget.spent),reserved=units(budget.reserved),held=units(reservation.maximum);
 if(spent+reserved>MAX)throw new RangeError('amount-overflow');
 if(held>reserved)throw new RangeError('reservation-not-held');
 if(!['unknown','accepted','rejected','settled'].includes(outcome))throw new TypeError('invalid-cost-outcome');
 if(outcome==='unknown'||outcome==='accepted'||outcome==='rejected'&&verifiedNoCharge!==true){
  if(actual!==null)throw new TypeError('unverified-settlement');
  return {state:'held',nextSpent:spent.toString(),nextReserved:reserved.toString(),stopFurtherWork:spent+reserved>cap};
 }
 let charge=0n;
 if(outcome==='settled'){
  same(budget,actual);if(actual.verified!==true)throw new TypeError('unverified-settlement');charge=units(actual.units);
 }else if(actual!==null)throw new TypeError('unexpected-settlement');
 const nextSpent=spent+charge,nextReserved=reserved-held;
 return {state:outcome==='settled'?'settled':'released',nextSpent:safe(nextSpent),nextReserved:safe(nextReserved),
  overReservation:charge>held,stopFurtherWork:charge>held||nextSpent+nextReserved>cap};
}
