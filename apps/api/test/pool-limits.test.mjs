import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
test('every pg pool has a connect timeout so requests cannot queue forever',()=>{
  const s=fs.readFileSync(new URL('../src/db.mjs',import.meta.url),'utf8');
  const pools=s.match(/new pg\.Pool\(\{ ?statement_timeout/g)||[];
  const guarded=s.match(/connectionTimeoutMillis/g)||[];
  assert.ok(pools.length>=3&&guarded.length>=pools.length);
});
