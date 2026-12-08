// Local browser file choice only. No upload or automatic save.
(()=>{
 const english=()=>document.documentElement.lang==='en';
 function refresh(){for(const button of document.querySelectorAll('[data-local-file]')){const input=document.getElementById(button.dataset.localFile),name=document.getElementById(button.getAttribute('aria-describedby'));if(!input||!name)continue;const png=button.dataset.fileKind==='png';button.textContent=english()?(png?'Choose PNG image':'Choose CSV file'):(png?'اختر صورة PNG':'اختر ملف CSV');name.textContent=input.files?.[0]?.name||(english()?'No file selected':'لم يتم اختيار ملف');}}
 document.addEventListener('click',event=>{const button=event.target.closest('[data-local-file]');if(!button||button.disabled)return;const input=document.getElementById(button.dataset.localFile);if(input&&!input.disabled)input.click();});
 document.addEventListener('change',event=>{if(event.target.matches('input[type=file]'))refresh();});
 new MutationObserver(refresh).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
 new MutationObserver(refresh).observe(document.getElementById('studioBriefEditor'),{childList:true});
 window.refreshLocalFilePickers=refresh;refresh();
})();
