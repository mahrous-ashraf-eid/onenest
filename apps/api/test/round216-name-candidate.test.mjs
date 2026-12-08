import{test}from'node:test';import assert from'node:assert/strict';import{customerNameCandidate as name}from'../src/customer-name-candidate.mjs';
test('explicit Egyptian labels, punctuation and multiline boundaries',()=>{for(const text of ['اسمي محمود، رقمي 01012345678','إسمي محمود. العنوان شارع 5','اسمى محمود\nرقمي 01012345678','الاسم: محمود، العنوان شارع 5','الإسم: محمود والدفع كاش','أسمى محمود'])assert.deepEqual(name(text),{status:'candidate',value:'محمود'},text);});
test('multi-token waw names preserved, labeled PII never appended',()=>{for(const [text,value]of [['اسمي محمود وليد والدفع كاش','محمود وليد'],['اسمي عبد الرحمن وائل، رقمي 01012345678','عبد الرحمن وائل'],['اسمي محمد وائل رقمي 01012345678 العنوان شارع 5','محمد وائل'],['اسمي Mahmoud Eid، التوصيل القاهرة','Mahmoud Eid']])assert.deepEqual(name(text),{status:'candidate',value},text);});
test('unbounded PII, multiple labels and propositions need clarification',()=>{for(const text of ['اسمي محمود 01012345678 شارع 5','اسمي محمود اسمي أحمد','اسمي مش مهم','الاسم: عايز الطلب','اسمي محمود 5'])assert.equal(name(text).status,'ambiguous',text);for(const text of ['أنا محمود','عايز أطلب','محمود وليد'])assert.equal(name(text).status,'absent');});

test('references and questions never replace or erase a candidate, glued duplicate clarifies',()=>{
for(const text of ['الاسم بتاع المنتج إيه؟','الاسم ده مش مظبوط','ايه اسمي المنتج ده؟','الاسم على الفاتورة أحمد','اسم المنتج ايه'])assert.equal(name(text).status,'absent',text);
assert.equal(name('اسمي أحمد واسمي محمد').status,'ambiguous');
assert.equal(name('اسمي أحمد علي بالمناسبة العنوان في مدينة نصر').status,'ambiguous');
assert.deepEqual(name('الاسم الكامل: أحمد علي'),{status:'candidate',value:'أحمد علي'});
});

test('Ali spelling and separate delivery questions do not suppress a labeled name',()=>{
for(const text of ['اسمي أحمد على','الاسم: أحمد على، التوصيل امتى؟','التوصيل امتى؟ الاسم: أحمد على','اسمي أحمد على\nهل التوصيل متاح؟'])assert.deepEqual(name(text),{status:'candidate',value:'أحمد على'},text);
assert.equal(name('اسمي أحمد؟').status,'ambiguous');assert.equal(name('ايه اسمي المنتج ده؟').status,'absent');
});
