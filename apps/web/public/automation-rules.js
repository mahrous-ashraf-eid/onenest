// Automation section: budget rules (ordered, first match wins), a "try your rules" simulator and alert/report settings.
// Local only: rules never change a budget or pause a campaign, and nothing is sent to Telegram or Meta. Our own code.
const AUR_METRICS=[['costPerResult','تكلفة النتيجة','Cost per result'],['spend','المصروف','Spend'],['results','النتايج','Results'],['roas','عائد الإنفاق ROAS','ROAS'],['ctr','نسبة الضغط CTR','CTR'],['frequency','التكرار','Frequency']];
const AUR_OPS=[['gt','أكبر من','is above'],['gte','أكبر من أو يساوي','is at least'],['lt','أقل من','is below'],['lte','أقل من أو يساوي','is at most']];
const AUR_WINDOWS=[['today','النهارده','Today'],['last3d','آخر 3 أيام','Last 3 days'],['last7d','آخر 7 أيام','Last 7 days'],['lifetime','من أول الحملة','Lifetime']];
const AUR_ACTIONS=[['pause','وقّف الحملة','Pause the campaign'],['increaseBudgetPct','زوّد الميزانية %','Raise budget %'],['decreaseBudgetPct','قلّل الميزانية %','Lower budget %'],['notifyOnly','نبّهني بس','Notify only']];
const AUR_TPL_LABELS={stop_loss:[0,'وقف الخسارة','Stop loss'],scale_up:[0,'زوّد الميزانية','Scale up'],no_results:[0,'صرف من غير نتايج','Spend without results']};
let aurRules=[],aurTemplates={},aurEdit=null,aurPrefs=null,aurPrefsV=0,aurSimRows=[{campaign:'',window:'last3d',spend:'',results:'',dailyBudget:''}];
const aurL=(t,i)=>t[hdRoot.lang==='ar'?1:2];
function aurSel(id,label,list,val){return adsSel(id,label,list.map(x=>[x[0],aurL(x)]),val);}
function aurMsg(t){const m=$('aurMsg');if(m)m.textContent=t;}
function aurSummary(r){const c=r.condition,a=r.action,m=AUR_METRICS.find(x=>x[0]===c.metric),o=AUR_OPS.find(x=>x[0]===c.op),w=AUR_WINDOWS.find(x=>x[0]===c.window),ac=AUR_ACTIONS.find(x=>x[0]===a.type);
 const cond=adsT('لو ','If ')+aurL(m)+' '+aurL(o)+' '+c.value+' ('+aurL(w)+')'+(c.minSpend?adsT(' وصرفت على الأقل '+c.minSpend,' and spent at least '+c.minSpend):'');
 return cond+' → '+aurL(ac)+(a.pct?' '+a.pct+'%':'')+(a.maxDailyBudget?adsT(' (سقف '+a.maxDailyBudget+')',' (cap '+a.maxDailyBudget+')'):'');}
async function loadBudgetRules(){
 const host=$('autoBudget');if(!host||!tenantId)return;const t=tenantId;
 const [r,p]=await Promise.all([api(`/api/tenants/${t}/budget-rules`),api(`/api/tenants/${t}/automation-prefs`)]);if(t!==tenantId)return;
 if(r.status===403||r.status===404){host.replaceChildren();return;}
 if(r.status===200){aurRules=r.data.items;aurTemplates=r.data.templates;}if(p.status===200){aurPrefs=p.data.prefs;aurPrefsV=p.data.version;}
 aurRender();
}
function aurField(id,label,type,val,extra){return adsFld(id,label,type,val,extra||{});}
function aurRender(){
 const host=$('autoBudget');host.replaceChildren();
 const tplBtns=Object.keys(AUR_TPL_LABELS).map(k=>adsH('button',{type:'button',class:'ghost','data-aur':'tpl','data-k':k,text:aurL(AUR_TPL_LABELS[k])}));
 const list=aurRules.length?aurRules.map((it,i)=>adsH('div',{class:'aurRule'+(it.rule.enabled?'':' off')},
   adsH('div',{class:'aurRuleMain'},adsH('b',{text:(i+1)+'. '+it.rule.name}),adsH('small',{class:'mut',text:aurSummary(it.rule)})),
   adsH('div',{class:'row wrap aurRuleBtns'},
    adsH('button',{type:'button',class:'ghost','data-aur':'toggle','data-id':it.id,'aria-pressed':it.rule.enabled?'true':'false',text:it.rule.enabled?adsT('شغّالة','On'):adsT('متوقفة','Off')}),
    adsH('button',{type:'button',class:'ghost','data-aur':'up','data-id':it.id,'aria-label':adsT('فوق','Up'),text:'↑',disabled:i===0||null}),
    adsH('button',{type:'button',class:'ghost','data-aur':'down','data-id':it.id,'aria-label':adsT('تحت','Down'),text:'↓',disabled:i===aurRules.length-1||null}),
    adsH('button',{type:'button',class:'ghost','data-aur':'edit','data-id':it.id,text:adsT('تعديل','Edit')}),
    adsH('button',{type:'button',class:'ghost danger','data-aur':'del','data-id':it.id,text:adsT('مسح','Delete')})))):[adsH('p',{class:'mut',text:adsT('مفيش قواعد لسه. ابدأ من شكل جاهز.','No rules yet. Start from a ready-made one.')})];
 host.append(adsH('div',{class:'card'},adsH('h2',{text:adsT('قواعد الميزانية','Budget rules')}),
  adsH('p',{class:'mut',text:adsT('القواعد بتتطبق بالترتيب وأول قاعدة تطابق هي اللي بتكسب. دي نصايح ومحاكاة بس: مفيش ميزانية بتتغير ولا حملة بتتوقف في ميتا.','Rules run in order and the first match wins. This is advice and simulation only: no budget changes and no campaign is paused on Meta.')}),
  adsH('div',{class:'row wrap'},adsH('button',{type:'button','data-aur':'new',text:adsT('قاعدة جديدة','New rule')}),tplBtns),
  adsH('div',{class:'aurList'},list),aurEdit?aurForm():null),
  adsH('div',{class:'card'},adsH('h2',{text:adsT('جرّب القواعد','Try your rules')}),
   adsH('p',{class:'mut',text:adsT('اكتب أرقام حملة وشوف القواعد هتقول إيه. مفيش حاجة بتتسجل.','Type a campaign\'s numbers and see what your rules would say. Nothing is saved.')}),
   adsH('div',{id:'aurSim'},aurSimRows.map((r,i)=>adsH('div',{class:'row wrap aurSimRow'},aurField('aurS'+i+'n',adsT('الحملة','Campaign'),'text',r.campaign,{maxlength:160}),aurSel('aurS'+i+'w',adsT('الفترة','Window'),AUR_WINDOWS,r.window),aurField('aurS'+i+'s',adsT('المصروف','Spend'),'number',r.spend,{min:0}),aurField('aurS'+i+'r',adsT('النتايج','Results'),'number',r.results,{min:0}),aurField('aurS'+i+'b',adsT('الميزانية اليومية','Daily budget'),'number',r.dailyBudget,{min:0})))),
   adsH('div',{class:'row wrap'},adsH('button',{type:'button',class:'ghost','data-aur':'addrow',text:adsT('+ حملة','+ Campaign'),disabled:aurSimRows.length>=10||null}),adsH('button',{type:'button','data-aur':'sim',text:adsT('جرّب','Try')})),
   adsH('div',{id:'aurSimOut',role:'status','aria-live':'polite'})),
  aurPrefsCard(),adsH('p',{class:'mut',id:'aurMsg',role:'status','aria-live':'polite'}));
}
function aurForm(){
 const r=aurEdit.rule,c=r.condition,a=r.action;
 return adsH('div',{class:'card aurForm'},adsH('h3',{text:aurEdit.id?adsT('تعديل القاعدة','Edit rule'):adsT('قاعدة جديدة','New rule')}),
  aurField('aurName',adsT('اسم القاعدة','Rule name'),'text',r.name,{maxlength:80}),
  adsH('div',{class:'row wrap'},aurSel('aurMetric',adsT('لو','When'),AUR_METRICS,c.metric),aurSel('aurOp',adsT('يكون','is'),AUR_OPS,c.op),aurField('aurValue',adsT('القيمة','Value'),'number',c.value,{min:0}),aurSel('aurWin',adsT('الفترة','Window'),AUR_WINDOWS,c.window)),
  adsH('div',{class:'row wrap'},aurField('aurMinSpend',adsT('أقل مصروف قبل ما القاعدة تشتغل','Minimum spend before the rule applies'),'number',c.minSpend,{min:0}),aurField('aurMinRes',adsT('أقل عدد نتايج','Minimum results'),'number',c.minResults,{min:0})),
  adsH('div',{class:'row wrap'},aurSel('aurAct',adsT('اعمل','Then'),AUR_ACTIONS,a.type),aurField('aurPct',adsT('النسبة %','Percent %'),'number',a.pct,{min:1,max:100}),aurField('aurCap',adsT('أقصى ميزانية يومية (اختياري)','Max daily budget (optional)'),'number',a.maxDailyBudget,{min:0})),
  adsH('div',{class:'row wrap'},adsH('button',{type:'button','data-aur':'save',text:adsT('حفظ','Save')}),adsH('button',{type:'button',class:'ghost','data-aur':'cancel',text:adsT('إلغاء','Cancel')})));
}
function aurPrefsCard(){
 const p=aurPrefs||{balanceAlert:{enabled:false,belowAmount:''},report:{frequency:'off',hour:9,weekday:6,accounts:[]}};const wd=[['6','السبت','Saturday'],['0','الأحد','Sunday'],['1','الإثنين','Monday'],['2','التلات','Tuesday'],['3','الأربع','Wednesday'],['4','الخميس','Thursday'],['5','الجمعة','Friday']];
 return adsH('div',{class:'card'},adsH('h2',{text:adsT('التنبيهات والتقارير','Alerts and reports')}),
  adsH('p',{class:'mut',text:adsT('تليجرام مش متوصل لسه، فالتنبيهات هنا إعدادات محفوظة بس ومفيش حاجة بتتبعت. الربط بتليجرام قرار منك.','Telegram is not connected yet, so these are saved settings only and nothing is sent. Connecting Telegram is your decision.')}),
  adsTog('aurBal',adsT('نبّهني لما رصيد الإعلانات يقل','Alert me when the ad balance is low'),p.balanceAlert.enabled),
  aurField('aurBalAmt',adsT('لما يقل عن (EGP)','When below (EGP)'),'number',p.balanceAlert.belowAmount,{min:0}),
  adsH('div',{class:'row wrap'},aurSel('aurRepF',adsT('تقرير الأداء','Performance report'),[['off','مقفول','Off'],['daily','كل يوم','Daily'],['weekly','كل أسبوع','Weekly']],p.report.frequency),aurField('aurRepH',adsT('الساعة (0 لـ 23)','Hour (0 to 23)'),'number',p.report.hour,{min:0,max:23}),aurSel('aurRepD',adsT('اليوم (للأسبوعي)','Day (weekly)'),wd,String(p.report.weekday))),
  adsH('button',{type:'button','data-aur':'savePrefs',text:adsT('حفظ الإعدادات','Save settings')}));
}
function aurCollect(){const n=id=>$(id).value;const num=id=>n(id)===''?'':Number(n(id));const act=n('aurAct');
 return{name:n('aurName'),enabled:aurEdit.rule.enabled,condition:{metric:n('aurMetric'),op:n('aurOp'),value:num('aurValue'),window:n('aurWin'),minSpend:num('aurMinSpend')||0,minResults:num('aurMinRes')||0},action:{type:act,pct:num('aurPct'),maxDailyBudget:num('aurCap')}};}
async function aurPost(path,body){const t=tenantId;const r=await api(`/api/tenants/${t}/${path}`,{method:'POST',body:JSON.stringify(body)});if(t!==tenantId)return null;return r;}
document.addEventListener('click',async e=>{const el=e.target.closest('[data-aur]');if(!el||!$('autoBudget')?.contains(el))return;const act=el.dataset.aur,id=el.dataset.id,it=aurRules.find(x=>x.id===id);
 const fail=r=>{aurMsg(r.data?.error||tr('errGeneric'));};
 if(act==='new'){aurEdit={id:null,version:0,rule:{...structuredClone(aurTemplates.stop_loss||{name:'',enabled:false,condition:{metric:'costPerResult',op:'gt',value:100,window:'last3d',minSpend:0,minResults:0},action:{type:'pause',pct:'',maxDailyBudget:''}}),name:'',enabled:false}};return aurRender();}
 if(act==='tpl'){const base=structuredClone(aurTemplates[el.dataset.k]);aurEdit={id:null,version:0,rule:base};return aurRender();}
 if(act==='cancel'){aurEdit=null;return aurRender();}
 if(act==='edit'&&it){aurEdit={id:it.id,version:it.version,rule:structuredClone(it.rule)};return aurRender();}
 if(act==='save'){const r=await aurPost('budget-rules'+(aurEdit.id?'/'+aurEdit.id:''),{action:'save',expectedVersion:aurEdit.version,rule:aurCollect()});if(!r)return;if(r.status!==200)return fail(r);aurEdit=null;await loadBudgetRules();return aurMsg(adsT('اتحفظت القاعدة. لسه متوقفة لحد ما تشغّلها.','Rule saved.'));}
 if(act==='toggle'&&it){const r=await aurPost('budget-rules/'+id,{action:'save',expectedVersion:it.version,rule:{...it.rule,enabled:!it.rule.enabled}});if(!r)return;if(r.status!==200)return fail(r);return loadBudgetRules();}
 if((act==='up'||act==='down')&&it){const i=aurRules.indexOf(it);const r=await aurPost('budget-rules/'+id,{action:'move',expectedVersion:it.version,position:act==='up'?i-1:i+1});if(!r)return;if(r.status!==200)return fail(r);return loadBudgetRules();}
 if(act==='del'&&it){if(!confirm(adsT('تمسح القاعدة دي؟','Delete this rule?')))return;const r=await aurPost('budget-rules/'+id,{action:'delete',expectedVersion:it.version});if(!r)return;if(r.status!==200)return fail(r);return loadBudgetRules();}
 if(act==='addrow'){aurSimCollect();aurSimRows.push({campaign:'',window:'last3d',spend:'',results:'',dailyBudget:''});return aurRender();}
 if(act==='sim'){aurSimCollect();const stats=aurSimRows.filter(r=>r.campaign.trim()).map(r=>({campaign:r.campaign.trim(),window:r.window,spend:Number(r.spend)||0,results:Number(r.results)||0,dailyBudget:Number(r.dailyBudget)||0}));const out=$('aurSimOut');if(!stats.length){out.textContent=adsT('اكتب اسم حملة واحدة على الأقل.','Enter at least one campaign name.');return;}
  const r=await aurPost('budget-rules/simulate',{stats});if(!r)return;if(r.status!==200)return fail(r);out.replaceChildren(adsH('p',{class:'mut',text:r.data.note}),...r.data.decisions.map(d=>adsH('div',{class:'aurDecision'},adsH('b',{text:d.campaign}),' → ',d.matched?adsH('span',{text:aurL(AUR_ACTIONS.find(x=>x[0]===d.advice)||[0,d.advice,d.advice])+(d.suggestedDailyBudget?' ('+d.currentDailyBudget+' → '+d.suggestedDailyBudget+')':'')+' · '+d.ruleName}):adsH('span',{class:'mut',text:adsT('مفيش تغيير','No change')}))));return;}
 if(act==='savePrefs'){const n=id=>$(id).value;const prefs={balanceAlert:{enabled:$('aurBal').checked,belowAmount:n('aurBalAmt')===''?'':Number(n('aurBalAmt'))},report:{frequency:n('aurRepF'),hour:Number(n('aurRepH')),weekday:Number(n('aurRepD')),accounts:aurPrefs?.report?.accounts||[]}};
  const r=await aurPost('automation-prefs',{expectedVersion:aurPrefsV,prefs});if(!r)return;if(r.status!==200)return fail(r);aurPrefs=r.data.prefs;aurPrefsV=r.data.version;return aurMsg(adsT('اتحفظت الإعدادات. مفيش حاجة بتتبعت لحد ما تربط تليجرام.','Settings saved. Nothing is sent until Telegram is connected.'));}
});
function aurSimCollect(){aurSimRows=aurSimRows.map((r,i)=>{const g=s=>$('aurS'+i+s);return g('n')?{campaign:g('n').value,window:g('w').value,spend:g('s').value,results:g('r').value,dailyBudget:g('b').value}:r;});}
window.loadBudgetRules=loadBudgetRules;
