import test from 'node:test';import assert from 'node:assert/strict';
import {draftCheck,executionClaimCheck,minimizeMessage} from '../src/providers/draft-guards.mjs';
import {customerNameCandidate} from '../src/customer-name-candidate.mjs';
test('hostile long inputs never stall the guards (ReDoS)',()=>{
  const gens=[n=>'a.'.repeat(n/2)+'!',n=>'a-'.repeat(n/2)+'!',n=>'1 '.repeat(n/2)+'x',n=>'a@'.repeat(n/2),n=>'اسمي '.repeat(n/5)+'#',n=>' '.repeat(n)+'x'];
  for(const mk of gens)for(const [name,f] of [['draft',t=>draftCheck(t,{})],['exec',executionClaimCheck],['min',minimizeMessage],['name',customerNameCandidate]]){const t0=performance.now();f(mk(60000));assert.ok(performance.now()-t0<400,name+' too slow');}
});
