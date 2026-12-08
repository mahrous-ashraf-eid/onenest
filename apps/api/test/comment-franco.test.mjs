import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeComment,commentPreview} from '../src/comment-workflow.mjs';
test('Franco-Arab and stretched Arabic map to Arabic keywords',()=>{
 assert.ok(normalizeComment('bkam da?').includes('بكام'));
 assert.ok(normalizeComment('el se3r eh').includes('سعر'));
 assert.ok(normalizeComment('بكااااام').includes('بكام'));
 assert.ok(normalizeComment('3ayez a3ml order').includes('عايز'));
 assert.equal(normalizeComment('١٢٣'),'123');
 assert.equal(normalizeComment('hello world'),'hello world');
});
