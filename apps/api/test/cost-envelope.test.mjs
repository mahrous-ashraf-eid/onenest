import {test} from 'node:test';import assert from 'node:assert/strict';
import {reservationMath,settlementMath} from '../src/providers/cost-envelope.mjs';
const basis={currency:'USD',scale:6};
const budget={...basis,cap:'1000000',spent:'100',reserved:'200'};
const quote={...basis,maximum:'300',maximumKnown:true,validUntil:1000,rateEvidenceId:'official-rate-snapshot'};
const reserve=(b=budget,q=quote)=>reservationMath({budget:b,quote:q,now:999});
const settle=extra=>settlementMath({budget,reservation:quote,outcome:'unknown',...extra});
test('provider cost reservation uses exact integer arithmetic at cap boundary',()=>{
 assert.deepEqual(reserve(),{fits:true,nextReserved:'500',remaining:'999400',currency:'USD',scale:6});
 assert.equal(reserve({...budget,cap:'600'}).remaining,'0');assert.equal(reserve({...budget,cap:'599'}).fits,false);
 assert.equal(reserve({...budget,cap:'299'}).reason,'budget-already-exceeded');
 assert.equal(reserve({...budget,cap:'9007199254740995',spent:'9007199254740992',reserved:'0'},{...quote,maximum:'3'}).remaining,'0');
});
test('cost maximum needs live rate validity, explicit bound and same currency/scale',()=>{
 for(const bad of [{maximumKnown:false},{validUntil:999},{rateEvidenceId:''},{currency:'EGP'},{scale:2},{maximum:null},{maximum:'0.1'},{maximum:300}])assert.throws(()=>reserve(budget,{...quote,...bad}));
});
test('unsafe signs precision overflow missing numbers fail closed',()=>{
 for(const v of ['-1','+1','01','1e3','1.00',' 1','9223372036854775808',NaN,Infinity,null,{},[]])assert.throws(()=>reserve({...budget,cap:v}));
 assert.throws(()=>reserve({...budget,spent:'9223372036854775807',reserved:'1'}));
});
test('unknown or accepted results retain reservation, rejection alone is no charge proof',()=>{
 for(const outcome of ['unknown','accepted','rejected']){
  const b={...budget,reserved:'300'};const out=settle({budget:b,outcome});assert.equal(out.state,'held');assert.equal(out.nextReserved,'300');assert.equal(out.nextSpent,'100');
 }
 assert.throws(()=>settle({budget:{...budget,reserved:'300'},actual:{...basis,units:'1',verified:true}}));
});
test('only verified no-charge rejection releases; settlement is not clipped at cap',()=>{
 const b={...budget,reserved:'300'};
 assert.equal(settle({budget:b,outcome:'rejected',verifiedNoCharge:true}).nextReserved,'0');
 const out=settle({budget:{...b,cap:'400'},outcome:'settled',actual:{...basis,units:'500',verified:true}});
 assert.equal(out.nextSpent,'600');assert.equal(out.overReservation,true);assert.equal(out.stopFurtherWork,true);
 assert.throws(()=>settle({budget:b,outcome:'settled',actual:{...basis,units:'20',verified:false}}));
 assert.throws(()=>settle({budget:b,outcome:'settled',actual:{currency:'EGP',scale:6,units:'20',verified:true}}));
 assert.throws(()=>settle({outcome:'settled',actual:{...basis,units:'20',verified:true}}));
});
