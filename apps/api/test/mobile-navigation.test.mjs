import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
const css=await readFile(new URL('../../web/public/styles.css',import.meta.url),'utf8');
const html=await readFile(new URL('../../web/public/index.html',import.meta.url),'utf8');
const app=await readFile(new URL('../../web/public/app.js',import.meta.url),'utf8');
const i18n=await readFile(new URL('../../web/public/hd-landing.js',import.meta.url),'utf8');
test('mobile navigation is a hamburger drawer, language/theme outside it opposite the store picker',()=>{
 // burger opens a fixed side drawer from the inline start (right in RTL), scrim closes it
 assert.match(html,/data-action="toggleDrawer"/);
 assert.match(html,/id="drawerScrim"/);
 assert.match(css,/\.navBurger \{ display:inline-grid/);
 assert.match(css,/\.navWrap \{[^}]*position:fixed[^}]*inset-inline-start:0/s);
 assert.match(css,/body\.drawerOpen \.navWrap \{ transform:none/);
 assert.match(css,/body\.drawerOpen \.drawerScrim \{ display:block/);
 // drawer and its close control stay above the scrim, fully readable
 assert.match(css,/body\.drawerOpen \.side \{ z-index:95/);
 assert.match(css,/\.drawerClose \{ display:inline-grid/);
 assert.match(html,/id="drawerClose"[^>]*data-action="toggleDrawer"/);
 assert.match(app,/classList\.toggle\('drawerOpen', open\)/);
 // Escape closes; focus moves into the drawer and back to the burger; aria-expanded tracked
 assert.match(app,/keydown[\s\S]{0,120}Escape/);
 assert.match(app,/aria-expanded/);
 assert.match(app,/\$\('drawerClose'\)/);
 // choosing a destination closes the drawer through the same proper close: aria reset + focus to the selected view
 assert.match(app,/wasDrawerOpen[\s\S]{0,260}setDrawer\(false, heading/);
 // no masked strip and no collapsed destination grid remains
 assert.doesNotMatch(css,/grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(css,/\.sideNav\.canNext, \.sideNav\.canPrev, \.sideNav\.canNext\.canPrev \{ -webkit-mask-image:none; mask-image:none;/);
 assert.match(css,/\.navCue, \.navCue\.show \{ display:none;/);
 // language/theme live in the main header, outside the drawer
 const head=html.slice(html.indexOf('class="mainHead"'),html.indexOf('id="view-overview"'));
 assert.match(head,/id="langToggle2"/);assert.match(head,/id="themeToggle2"/);
 assert.match(head,/id="tenantSel"/);
 const aside=html.slice(html.indexOf('<aside'),html.indexOf('</aside>'));
 assert.doesNotMatch(aside,/langToggle2|themeToggle2/);
 // every destination stays reachable
 for(const view of ['overview','inbox','orders','products','content','linking','assistant','onboarding','settings','account'])assert.match(html,new RegExp('data-view="'+view+'"'));
 // English wordmark, Arabic interface — in both i18n dictionaries
 for(const src of [i18n,app]){assert.match(src,/brand: '<img class="oneNestSymbol green"/);assert.match(src,/oneNestWord.*OneNest<\/span>/);assert.doesNotMatch(src,/وان <b>نيست<\/b>/);}
});
