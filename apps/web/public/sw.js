// OneNest service worker: caches only the static app shell so it opens fast and shows a calm offline page.
// It never caches or touches /api/ requests (no data, no tokens stored here).
const V='onenest-shell-v1';
const SHELL=['/','/styles.css','/hd-tokens.css','/onenest-brand.css','/ux-polish.css','/nabih-lab.css','/tasks.css','/brand-onenest/app-icon.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()).catch(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
  e.respondWith(fetch(r).then(res=>{if(res.ok&&SHELL.includes(u.pathname)){const cp=res.clone();caches.open(V).then(c=>c.put(r,cp));}return res;}).catch(()=>caches.match(r).then(m=>m||new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;text-align:center;padding:3rem;direction:rtl">مفيش اتصال دلوقتي. افتح OneNest تاني لما النت يرجع.</body>',{status:503,headers:{'content-type':'text/html; charset=utf-8'}}))));
});
