import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PreparedResponsesProvider,AiAdapterError} from '../src/providers/responses-prepared.mjs';
const fakeKey='fixture-not-a-real-key';
const completed=data=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(data)}]}]}));
const make=(transport,opts={})=>new PreparedResponsesProvider({apiKey:fakeKey,model:'fixture-model',networkEnabled:true,transport,...opts});
const facts={productTitle:'ساعة تجريبية',price:100};
const error=(promise,code)=>assert.rejects(promise,e=>e instanceof AiAdapterError&&e.code===code&&!e.message.includes(fakeKey));

test('Prepared provider is network-disabled by default and not selected by the application registry',async()=>{
 let called=0;const p=new PreparedResponsesProvider({apiKey:fakeKey,model:'fixture-model',transport:()=>{called++;}});
 await error(p.generateCaption(facts),'provider_disabled');assert.equal(called,0);
 const {getAiProvider}=await import('../src/providers/ai.mjs');assert.equal(getAiProvider().isMock,true);
 assert.equal(JSON.stringify(p).includes(fakeKey),false);
});
test('Missing model/key fails before transport and never fabricates a default paid model',async()=>{
 let called=0;const p=new PreparedResponsesProvider({networkEnabled:true,transport:()=>called++});
 await error(p.generateCaption(facts),'provider_not_configured');assert.equal(called,0);
});
test('Request uses fixed Responses endpoint, bounded output, structured schema, no storage or action tools',async()=>{
 let captured;
 const p=make(async(url,options)=>{captured={url,options,body:JSON.parse(options.body)};return completed({text:'ساعة تجريبية بسعر 100 جنيه'});});
 const result=await p.generateCaption(facts);
 assert.equal(captured.url,'https://api.openai.com/v1/responses');assert.equal(captured.options.redirect,'error');
 assert.equal(captured.body.store,false);assert.equal(captured.body.max_output_tokens,1200);
 assert.equal(captured.body.text.format.type,'json_schema');assert.equal(captured.body.text.format.strict,true);
 assert.equal('tools' in captured.body,false);assert.equal('background' in captured.body,false);
 assert.equal(result.requiresMerchantReview,true);assert.equal(result.mock,false);
});
test('Transport failure is uncertain, sanitized, and never automatically retried',async()=>{
 let calls=0;const p=make(async()=>{calls++;throw new Error(fakeKey+' private provider detail');});
 await error(p.generateCaption(facts),'provider_result_uncertain');assert.equal(calls,1);
});
test('HTTP auth/rate-limit/server errors are typed without exposing remote error payloads',async()=>{
 for(const [status,code] of [[401,'provider_auth_error'],[403,'provider_auth_error'],[429,'provider_rate_limited'],[500,'provider_result_uncertain']])
  await error(make(async()=>new Response(fakeKey+' private text',{status})).generateCaption(facts),code);
});
test('Timeout aborts transport and remains an uncertain result rather than an implicit safe retry',async()=>{
 const p=make(async(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('fixture timeout')))),{timeoutMs:10});
 await error(p.generateCaption(facts),'provider_result_uncertain');
});
test('Body read is bounded even if a provider returns an unexpectedly large response',async()=>{
 await error(make(async()=>new Response('x'.repeat(70000))).generateCaption(facts),'provider_response_too_large');
});
test('Refusal and incomplete results are not delivered as usable drafts',async()=>{
 await error(make(async()=>new Response(JSON.stringify({status:'incomplete',output:[]}))).generateCaption(facts),'provider_incomplete');
 await error(make(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal',refusal:'private'}]}]}))).generateCaption(facts),'provider_refused');
});
test('Malformed JSON, schema mismatch and unexpected action output fail closed',async()=>{
 await error(make(async()=>new Response('not json')).generateCaption(facts),'provider_invalid_response');
 await error(make(async()=>completed({text:'hello',unapproved:'extra'})).generateCaption(facts),'provider_schema_mismatch');
 await error(make(async()=>new Response(JSON.stringify({status:'completed',output:[{type:'function_call',name:'send'}]}))).generateCaption(facts),'provider_unexpected_output');
});
test('Weekly plans contain exactly seven ordered days and only supplied product IDs',async()=>{
 const products=[{id:'p1',title:'منتج تجريبي',price:100,stock:2}];
 const items=Array.from({length:7},(_,i)=>({dayIndex:i,productId:'p1',caption:'نص تجريبي'}));
 const out=await make(async()=>completed({items})).generateWeeklyPlan({products});assert.equal(out.length,7);assert.ok(out.every(x=>x.requiresMerchantReview));
 await error(make(async()=>completed({items:items.map((x,i)=>i===3?{...x,productId:'other-tenant-product'}:x)})).generateWeeklyPlan({products}),'provider_schema_mismatch');
 await error(make(async()=>completed({items:items.slice(0,6)})).generateWeeklyPlan({products}),'provider_schema_mismatch');
});
test('Reply input is minimized and never includes a customer name or unrelated product fields',async()=>{
 let sent;const p=make(async(url,o)=>{sent=JSON.parse(o.body);return completed({text:'اقتراح داخلي'});});
 const out=await p.generateReply({customerMessage:'هل المنتج متاح؟',customerName:'not-forwarded',products:[{id:'p',title:'منتج',price:10,stock:2,privateCost:9}]});
 assert.equal(JSON.stringify(sent).includes('not-forwarded'),false);assert.equal(JSON.stringify(sent).includes('privateCost'),false);assert.equal(out.requiresMerchantReview,true);
});
test('Invalid merchant facts and unsupported output caps fail before any request',async()=>{
 let called=0;const p=make(async()=>{called++;return completed({text:'x'});});
 await error(p.generateCaption({...facts,price:-1}),'invalid_merchant_facts');await error(p.generateWeeklyPlan({products:[]}),'invalid_merchant_facts');
 assert.equal(called,0);assert.throws(()=>make(()=>{},{maxOutputTokens:100000}),e=>e.code==='invalid_output_limit');
});

test('Invented promotions/warranties, external contacts and a mismatched stated price are rejected',async()=>{
 for(const [text,code] of [
  ['ساعة تجريبية بسعر 1 جنيه','draft_unverified_price'],
  ['خصم 90% وضمان سنتين','draft_unverified_policy'],
  ['اطلب من https://example.test/pay','draft_external_contact'],
  ['واتساب +٢٠١٠١٢٣٤٥٦٧٨','draft_external_contact'],
 ])await error(make(async()=>completed({text})).generateCaption(facts),code);
});
test('Availability cannot be invented when the task supplied no stock fact',async()=>{
 await error(make(async()=>completed({text:'ساعة تجريبية متوفرة الآن'})).generateCaption(facts),'draft_unverified_stock');
});
test('Task-specific text limits reject excessive caption and reply drafts',async()=>{
 await error(make(async()=>completed({text:'ا'.repeat(1001)})).generateCaption(facts),'provider_schema_mismatch');
 await error(make(async()=>completed({text:'ا'.repeat(701)})).generateReply({customerMessage:'سؤال'}),'provider_schema_mismatch');
});
test('5xx preserves only safe request/usage metadata and remains an uncertain cost outcome',async()=>{
 const p=make(async()=>new Response(JSON.stringify({id:'resp_fixture',usage:{input_tokens:10,output_tokens:20,total_tokens:30,privateDetail:fakeKey},error:{message:fakeKey}}),{status:503,headers:{'x-request-id':'req_fixture'}}));
 await assert.rejects(p.generateCaption(facts),e=>{
  assert.equal(e.code,'provider_result_uncertain');assert.equal(e.providerMeta.costState,'uncertain');
  assert.equal(e.providerMeta.requestId,'req_fixture');assert.equal(e.providerMeta.responseId,'resp_fixture');
  assert.deepEqual(e.providerMeta.usage,{input_tokens:10,output_tokens:20,total_tokens:30});
  assert.equal(JSON.stringify(e).includes(fakeKey),false);return true;
 });
});
test('Malformed key whitespace/control configuration is rejected before calling transport',()=>{
 let calls=0;
 for(const apiKey of ['key\r\nX: bad','short',' key-with-space','bad key-format'])
  assert.throws(()=>new PreparedResponsesProvider({apiKey,model:'fixture',networkEnabled:true,transport:()=>calls++}),e=>e.code==='invalid_api_key_config');
 assert.equal(calls,0);
});
test('Unnecessary contacts, address lines and explicit name markers are redacted from message input',async()=>{
 let sent;const p=make(async(url,o)=>{sent=JSON.parse(o.body).input;return completed({text:'يرجى توضيح المنتج المطلوب'});});
 await p.generateReply({customerMessage:'محتاج المنتج\nاسمي اسم تجريبي\nهاتف ٠١٠١٢٣٤٥٦٧٨ وبريدي example@example.test\nالعنوان شارع اختبار 12'});
 for(const value of ['اسم تجريبي','01012345678','٠١٠١٢٣٤٥٦٧٨','example@example.test','شارع اختبار'])assert.equal(sent.includes(value),false);
 assert.equal(sent.includes('محتاج المنتج'),true);
});
test('Literal ASCII, Arabic and fullwidth social handles are rejected across every draft method',async()=>{
 for(const text of ['راسلنا @scamshop','راسلنا @متجر_تجريبي','راسلنا @shop.name','راسلنا ＠shop_name'])await error(make(async()=>completed({text})).generateCaption(facts),'draft_external_contact');
 await error(make(async()=>completed({text:'الرد من @shop'})).generateReply({customerMessage:'سؤال'}),'draft_external_contact');
 const products=[{id:'p',title:'منتج',price:100,stock:2}],items=Array.from({length:7},(_,dayIndex)=>({dayIndex,productId:'p',caption:dayIndex===4?'تابع @shop':'نص للمراجعة'}));
 await error(make(async()=>completed({items})).generateWeeklyPlan({products}),'draft_external_contact');
});
test('Literal social handles are minimized from reply inputs, not sent to transport',async()=>{
 let sent;const p=make(async(url,o)=>{sent=JSON.parse(o.body).input;return completed({text:'اقتراح داخلي للمراجعة'});});
 await p.generateReply({customerMessage:'محتاج المنتج، حسابي @test_shop وحساب آخر ＠متجر_تجريبي'});
 for(const value of ['@test_shop','test_shop','متجر_تجريبي','＠'])assert.equal(sent.includes(value),false);assert.ok(sent.includes('محتاج المنتج'));
});
test('Invisible format characters cannot hide handles or URLs from checks or minimization',async()=>{
 for(const text of ['@\u200bscamshop','@\u200dscamshop','h\u200bttp://evil.example','اطلب @\u202escamshop'])await error(make(async()=>completed({text})).generateCaption(facts),'draft_external_contact');
 let sent;const p=make(async(url,o)=>{sent=JSON.parse(o.body).input;return completed({text:'اقتراح للمراجعة'});});
 await p.generateReply({customerMessage:'حسابي @ali\u200b_99 وموقعي ht\u200btps://evil.example'});
 assert.equal(sent.includes('ali'),false);assert.equal(sent.includes('evil'),false);
});
