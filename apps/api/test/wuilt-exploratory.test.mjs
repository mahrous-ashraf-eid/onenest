import {test} from 'node:test';
import assert from 'node:assert/strict';
const {normalizeWuiltEvent}=await import('../src/providers/wuilt-exploratory.mjs');

const env={event:'ORDER_PLACED',payload:{id:'ord_1',orderNumber:'TEST-001',status:'pending'},
 metadata:{apiVersion:'2024-01',timestamp:'2026-11-23T00:00:00Z',storeId:'store_abc123'}};

test('documented envelope normalizes with unambiguous identity and honest flags',()=>{
 const n=normalizeWuiltEvent(env);assert.equal(n.state,'ok');
 assert.equal(n.event.idempotencyKey,'wuilt:store_abc123:ORDER_PLACED:ord_1');
 assert.equal(n.event.authenticated,false);
 assert.equal(n.event.emittedAt,'2026-11-23T00:00:00.000Z');
});
test('fail-closed on undocumented shapes',()=>{
 assert.equal(normalizeWuiltEvent({...env,event:'EVERYTHING'}).reason,'bad-event');
 assert.equal(normalizeWuiltEvent({...env,metadata:{...env.metadata,timestamp:'nope'}}).reason,'bad-metadata');
 assert.equal(normalizeWuiltEvent({...env,payload:{status:'pending'}}).reason,'unidentified-payload');
 assert.equal(normalizeWuiltEvent({...env,payload:null}).reason,'bad-payload');
 assert.equal(normalizeWuiltEvent({...env,payload:{id:'has:colon'}}).reason,'bad-eventId');
});
