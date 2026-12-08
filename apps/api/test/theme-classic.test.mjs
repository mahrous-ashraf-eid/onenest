import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
const pub=new URL('../../web/public/',import.meta.url);const rd=f=>fs.readFileSync(new URL(f,pub),'utf8');
test('classic theme exists next to light and dark and the toggle cycles all three',()=>{
  const css=rd('onenest-brand.css'),js=rd('app.js');
  assert.match(css,/\[data-theme="classic"\]\{[^}]*--hd-bg:#f2f4f6/);
  assert.match(js,/\['light',\s*'dark',\s*'classic'\]|\['dark', 'light', 'classic'\]/);
  assert.match(js,/light: 'dark', dark: 'classic', classic: 'light'/);
  assert.ok(css.includes('[data-theme="dark"]'));
});
test('insights card renders with textContent and SVG only (no innerHTML, no inline style)',()=>{
  const js=rd('app.js');const a=js.indexOf('function renderOvInsights');const b=js.indexOf('function renderOvOrders');
  const body=js.slice(a,b);assert.ok(a>0&&b>a);
  assert.ok(!/innerHTML/.test(body));assert.ok(!/setAttribute\('style'/.test(body));
  assert.ok(rd('index.html').includes('id="ovInsights"'));
});
