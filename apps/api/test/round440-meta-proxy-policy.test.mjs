import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const template = readFileSync(new URL('../../../deploy/nginx.conf.example', import.meta.url), 'utf8');
function block(start) {
  const index=template.indexOf(start);
  assert.notEqual(index,-1);
  const open=template.indexOf('{',index);
  return template.slice(open+1,template.indexOf('}',open));
}
test('Meta query-bearing subtree has separate HTTP reject and HTTPS proxy log policy',()=>{
  const starts=[...template.matchAll(/location ~ \^\/webhooks\/meta\(\?:\/\|\$\) \{/g)].map(x=>x.index);
  assert.equal(starts.length,2);
  const [http,https]=starts.map(i=>template.slice(i,template.indexOf('}',i)));
  for(const location of [http,https]) {
    assert.match(location,/access_log off;/);
    assert.match(location,/error_log \/dev\/null;/);
  }
  assert.match(http,/return 400;/);
  assert.doesNotMatch(http,/return 30[1278]|proxy_pass/);
  assert.match(https,/proxy_pass http:\/\/127\.0\.0\.1:8787;/);
  assert.match(https,/proxy_intercept_errors off;/);
  for(const value of ['Host CHANGE_ME_DOMAIN','X-Forwarded-Proto https','X-Forwarded-For $remote_addr','Connection ""']) assert.ok(https.includes('proxy_set_header '+value+';'));
});
test('ordinary redirect, URL-bearing diagnostics and callback protections remain scoped',()=>{
  assert.match(block('location / { return'),/return 308 https:\/\/CHANGE_ME_DOMAIN\$request_uri;/);
  assert.match(template,/error_log \/var\/log\/nginx\/onenest-error\.log warn;/);
  assert.equal((template.match(/location ~ \^\/connect\/callback\//g)||[]).length,2);
  const ordinary=template.slice(template.lastIndexOf('    location / {'));
  assert.doesNotMatch(ordinary,/error_log \/dev\/null/);
  assert.match(ordinary,/proxy_intercept_errors off;/);
});
