import test from 'node:test';import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';
import {metaStatus,metaVerify,metaSignatureOk} from '../src/meta-channel.mjs';
const env={META_ENABLED:'1',META_APP_SECRET:'s',META_VERIFY_TOKEN:'v',META_PAGE_TOKEN:'p'};
test('meta off by default',()=>{assert.equal(metaStatus({}).ready,false);assert.equal(metaVerify({'hub.mode':'subscribe','hub.verify_token':'v'},{}).status,404);assert.equal(metaSignatureOk('x','sha256=00',{}),false);});
test('meta verify and signature',()=>{
  assert.equal(metaVerify({'hub.mode':'subscribe','hub.verify_token':'v','hub.challenge':'42'},env).body,'42');
  assert.equal(metaVerify({'hub.mode':'subscribe','hub.verify_token':'bad','hub.challenge':'42'},env).status,403);
  const sig='sha256='+createHmac('sha256','s').update('body').digest('hex');
  assert.equal(metaSignatureOk('body',sig,env),true);assert.equal(metaSignatureOk('body2',sig,env),false);
});
