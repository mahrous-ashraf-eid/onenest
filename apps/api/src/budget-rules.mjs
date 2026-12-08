// Budget rules and automation preferences: saved settings plus a pure simulator. Nothing here talks to Meta, changes a budget, pauses a campaign or sends a message.
export const RULE_METRICS=['spend','results','costPerResult','roas','ctr','frequency'];
export const RULE_OPS=['gt','gte','lt','lte'];
export const RULE_WINDOWS=['today','last3d','last7d','lifetime'];
export const RULE_ACTIONS=['pause','increaseBudgetPct','decreaseBudgetPct','notifyOnly'];
const num=(v,min,max,{nullable=false}={})=>{if(v===undefined||v===null||v==='')return nullable?'':null;const n=typeof v==='number'?v:Number(v);return Number.isFinite(n)&&n>=min&&n<=max?n:null;};
const name=(v)=>typeof v==='string'&&!v.includes('\0')&&v.trim().length>=1&&v.trim().length<=80?v.trim():null;
const isObj=v=>v&&typeof v==='object'&&!Array.isArray(v);
export const RULE_TEMPLATES={
 stop_loss:{name:'وقف الخسارة',enabled:false,condition:{metric:'costPerResult',op:'gt',value:150,window:'last3d',minSpend:200,minResults:0},action:{type:'pause',pct:'',maxDailyBudget:''}},
 scale_up:{name:'زوّد الميزانية',enabled:false,condition:{metric:'roas',op:'gte',value:3,window:'last3d',minSpend:300,minResults:3},action:{type:'increaseBudgetPct',pct:20,maxDailyBudget:2000}},
 no_results:{name:'صرف من غير نتايج',enabled:false,condition:{metric:'results',op:'lte',value:0,window:'last3d',minSpend:250,minResults:0},action:{type:'pause',pct:'',maxDailyBudget:''}},
};
export function validateRule(x){
 if(!isObj(x))return null;const c=x.condition,a=x.action;if(!isObj(c)||!isObj(a))return null;
 const o={name:name(x.name),enabled:x.enabled===undefined?false:typeof x.enabled==='boolean'?x.enabled:null,
  condition:{metric:RULE_METRICS.includes(c.metric)?c.metric:null,op:RULE_OPS.includes(c.op)?c.op:null,value:num(c.value,0,100000000),window:c.window===undefined?'last3d':RULE_WINDOWS.includes(c.window)?c.window:null,minSpend:num(c.minSpend??0,0,100000000),minResults:num(c.minResults??0,0,1000000)},
  action:{type:RULE_ACTIONS.includes(a.type)?a.type:null,pct:num(a.pct,1,100,{nullable:true}),maxDailyBudget:num(a.maxDailyBudget,0,1000000,{nullable:true})}};
 if(['increaseBudgetPct','decreaseBudgetPct'].includes(o.action?.type)&&o.action.pct==='')return null;
 if(!['increaseBudgetPct','decreaseBudgetPct'].includes(o.action.type)){o.action.pct='';o.action.maxDailyBudget='';}
 for(const v of[o.name,o.enabled,...Object.values(o.condition),...Object.values(o.action)])if(v===null)return null;
 return o;
}
const cmp={gt:(a,b)=>a>b,gte:(a,b)=>a>=b,lt:(a,b)=>a<b,lte:(a,b)=>a<=b};
// stats: [{campaign, window, spend, results, costPerResult, roas, ctr, frequency, dailyBudget, status}] supplied by the merchant (or an import). Rules run in order, the first match wins. Output is advice only.
export function simulateRules(rules,stats){
 const out=[];
 for(const s of stats){
  if(!isObj(s)||typeof s.campaign!=='string')continue;
  const spend=Number(s.spend)||0,results=Number(s.results)||0;
  const m={spend,results,costPerResult:s.costPerResult!==undefined&&s.costPerResult!==null?Number(s.costPerResult):results>0?spend/results:null,roas:s.roas===undefined?null:Number(s.roas),ctr:s.ctr===undefined?null:Number(s.ctr),frequency:s.frequency===undefined?null:Number(s.frequency)};
  let hit=null;
  for(const r of rules){
   if(!r.rule.enabled)continue;const c=r.rule.condition;
   if((s.window||'last3d')!==c.window)continue;
   if(spend<c.minSpend||results<c.minResults)continue;
   const v=m[c.metric];if(v===null||v===undefined||!Number.isFinite(v))continue;
   if(!cmp[c.op](v,c.value))continue;
   hit=r;break;
  }
  if(!hit){out.push({campaign:s.campaign,matched:false,advice:'noChange'});continue;}
  const a=hit.rule.action,db=Number(s.dailyBudget)||0;let newBudget=null;
  if(a.type==='increaseBudgetPct'){newBudget=Math.round(db*(1+a.pct/100));if(a.maxDailyBudget!==''&&a.maxDailyBudget>0)newBudget=Math.min(newBudget,a.maxDailyBudget);}
  if(a.type==='decreaseBudgetPct')newBudget=Math.round(db*(1-a.pct/100));
  out.push({campaign:s.campaign,matched:true,ruleId:hit.id,ruleName:hit.rule.name,advice:a.type,currentDailyBudget:db||null,suggestedDailyBudget:newBudget});
 }
 return{decisions:out,applied:false,externalChanges:false,note:'محاكاة فقط: مفيش ميزانية اتغيرت ولا حملة اتوقفت'};
}
export const PREF_FREQ=['off','daily','weekly'];
export function defaultPrefs(){return{balanceAlert:{enabled:false,belowAmount:''},report:{frequency:'off',hour:9,weekday:6,accounts:[]},alertChannel:{type:'telegram',connected:false}};}
export function validatePrefs(x){
 if(!isObj(x))return null;const d=defaultPrefs(),b=x.balanceAlert??d.balanceAlert,r=x.report??d.report;if(!isObj(b)||!isObj(r))return null;
 if(x.alertChannel!==undefined&&(!isObj(x.alertChannel)||x.alertChannel.connected===true))return null; // a channel is only ever "connected" by a real connect flow, never by saving settings
 const accounts=r.accounts===undefined?[]:Array.isArray(r.accounts)&&r.accounts.length<=20&&r.accounts.every(a=>typeof a==='string'&&a.length>=1&&a.length<=120&&!a.includes('\0'))?[...new Set(r.accounts)]:null;
 const o={balanceAlert:{enabled:b.enabled===undefined?false:typeof b.enabled==='boolean'?b.enabled:null,belowAmount:num(b.belowAmount,0,100000000,{nullable:true})},report:{frequency:r.frequency===undefined?'off':PREF_FREQ.includes(r.frequency)?r.frequency:null,hour:num(r.hour??9,0,23),weekday:num(r.weekday??6,0,6),accounts},alertChannel:{type:'telegram',connected:false}};
 if(Number.isInteger(o.report.hour)===false||Number.isInteger(o.report.weekday)===false)return null;
 if(o.balanceAlert.enabled===true&&o.balanceAlert.belowAmount==='')return null;
 for(const v of[o.balanceAlert.enabled,o.balanceAlert.belowAmount,o.report.frequency,o.report.hour,o.report.weekday,o.report.accounts])if(v===null)return null;
 return o;
}
export function ruleManifest(row){return{id:row.id,rule:row.rule,position:row.position,version:row.version,schema:'onenest-budget-rule-v1',localOnly:true,appliesChanges:false,providerCalls:false,externalSend:false};}
