// Mobile experience: installable app (PWA) + bottom tab bar on phones. Static shell only, no data cached.
(function(){
'use strict';
if('serviceWorker' in navigator&&location.protocol.startsWith('http')){navigator.serviceWorker.register('/sw.js').catch(()=>{});}
const isEn=()=>document.documentElement.lang==='en'||(typeof hdRoot!=='undefined'&&hdRoot.lang==='en');
const items=[['overview','🏠','الرئيسية','Home'],['inbox','💬','الرسائل','Inbox'],['orders','📦','الأوردرات','Orders'],['tasks','✅','المهام','Tasks'],['more','☰','المزيد','More']];
const ICONS={"overview": "<path d=\"M3 11l9-8 9 8M5 10v10h14V10\"/>", "inbox": "<path d=\"M21 12a8 8 0 0 1-11.5 7.2L4 20l1-4.5A8 8 0 1 1 21 12z\"/>", "orders": "<path d=\"M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10\"/>", "tasks": "<path d=\"M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9\"/>", "more": "<path d=\"M4 6h16M4 12h16M4 18h16\"/>"};
function build(){
  if(document.getElementById('obBar'))return;
  const bar=document.createElement('nav');bar.id='obBar';bar.setAttribute('aria-label','Main');
  for(const [v,g,ar,en] of items){const b=document.createElement('button');b.type='button';b.dataset.v=v;
    const s=document.createElement('span');s.className='g';s.setAttribute('aria-hidden','true');s.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+ICONS[v]+'</svg>';
    const t=document.createElement('span');t.textContent=isEn()?en:ar;b.append(s,t);
    b.addEventListener('click',()=>{if(v==='more'){const x=document.getElementById('navBurger');if(x)x.click();return;}const n=document.querySelector('.navItem[data-view="'+v+'"]');if(n)n.click();});
    bar.appendChild(b);}
  (document.getElementById('dashView')||document.body).appendChild(bar);
  const sync=()=>{const on=document.querySelector('.view:not(.hidden)');const id=on?on.id.replace('view-',''):'';bar.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.v===id));
    bar.querySelectorAll('button').forEach(b=>{const it=items.find(i=>i[0]===b.dataset.v);if(it)b.lastChild.textContent=isEn()?it[3]:it[2];});
  };
  new MutationObserver(sync).observe(document.body,{subtree:true,attributes:true,attributeFilter:['class']});sync();
}
if(document.readyState!=='loading')build();else document.addEventListener('DOMContentLoaded',build);
})();
