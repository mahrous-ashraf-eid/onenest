// OneNest UX polish: one demo ribbon plus hiding developer notes behind a "details" toggle.
(function(){
  var KEEP='#needYouList,#ovOrdersList,#ovConvsList,#ovCommentsList,.nabihContext,.msg,[data-status],[data-context-status]';
  function en(){return document.documentElement.lang==='en';}
  function ribbon(){
    var main=document.querySelector('.main');if(!main||document.getElementById('demoRibbon'))return;
    var r=document.createElement('div');r.id='demoRibbon';r.className='demoRibbon';
    var s=document.createElement('span'),b=document.createElement('button');b.type='button';
    r.appendChild(s);r.appendChild(b);main.insertBefore(r,main.firstChild);
    b.addEventListener('click',function(){document.body.classList.toggle('showDemoInfo');label();});
    window.__uxLabel=label;label();
    function label(){var on=document.body.classList.contains('showDemoInfo');
      var a=en()?'Demo version: real platform links and the smart assistant are not switched on yet.':'نسخة تجريبية: الربط الحقيقي بالمنصات ونبيه الذكي لسه مش متفعلين.';
      var c=on?(en()?'Hide details':'إخفاء التفاصيل'):(en()?'Details':'تفاصيل');
      if(s.textContent!==a)s.textContent=a;if(b.textContent!==c)b.textContent=c;}
  }
  function mark(){
    document.querySelectorAll('.view p.mut[data-i18n],.view .fs12.mut[data-i18n],.view p.small[data-i18n]').forEach(function(p){
      if(p.classList.contains('devNote'))return;
      if(p.closest(KEEP)||p.id)return;
      if((p.textContent||'').trim().length>85){var card=p.closest('.card'),others=card?[].slice.call(card.children).filter(function(x){return x!==p&&!/^H[1-6]$/.test(x.tagName);}):[1];if(!card||others.length)p.classList.add('devNote');}
    });
    document.querySelectorAll('.view [id$="Scope"],.view [id$="Note"].mut').forEach(function(p){if(!p.closest('.nabihContext'))p.classList.add('devNote');});
    var L={inbox:['الرسائل','Inbox'],comments:['التعليقات','Comments'],orders:['الأوردرات','Orders'],products:['المنتجات','Products'],ads:['الإعلانات','Ads'],calendar:['الجدولة','Scheduling'],bookings:['الحجوزات','Bookings'],assistant:['المساعد','Assistant'],automation:['الأتمتة','Automation'],billing:['الفواتير والنقاط','Billing'],settings:['الإعدادات','Settings']};
    document.querySelectorAll('#secList label').forEach(function(l){var i=l.querySelector('input');if(!i||!L[i.value])return;var want=' '+L[i.value][en()?1:0];var n=l.lastChild;if(n&&n.nodeType===3&&n.textContent!==want)n.textContent=want;});
    if(window.__uxLabel)window.__uxLabel();
  }
  var t=null;function later(){clearTimeout(t);t=setTimeout(function(){mark();},60);}
  new MutationObserver(function(m){for(var i=0;i<m.length;i++){var tg=m[i].target;if(tg&&tg.closest&&tg.closest('#demoRibbon'))continue;if(m[i].type==='attributes'&&m[i].attributeName==='class'&&!(tg===document.documentElement||tg.classList&&tg.classList.contains('view')))continue;later();return;}}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['lang','class']});
  document.addEventListener('DOMContentLoaded',later);later();
})();
