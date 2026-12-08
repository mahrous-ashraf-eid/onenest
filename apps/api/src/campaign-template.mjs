// Campaign templates: saved settings only. Nothing here talks to Meta, launches a campaign or spends money.
const ENUM={objective:['sales','leads','traffic','messages','awareness'],budgetStrategy:['CBO','ABO'],conversionEvent:['Purchase','AddToCart','InitiateCheckout','Lead','ViewContent'],cta:['SHOP_NOW','LEARN_MORE','ORDER_NOW','SIGN_UP','CONTACT_US','SEND_MESSAGE','NO_BUTTON'],start:['now','nextDay'],gender:['all','men','women'],devices:['all','mobile','desktop'],brandSafety:['expanded','moderate','limited'],bidStrategy:['lowest-cost','cost-cap','bid-cap','roas-goal'],attribution:['7d-click-1d-view','7d-click','1d-click','1d-view']};
export const TEMPLATE_ENUMS=ENUM;
export const COUNTRIES=['EG','SA','AE','KW','QA','BH','OM','JO','IQ','LB','MA','DZ','TN','LY'];
export const PLACEMENTS=['facebook','instagram','messenger','audience_network','whatsapp','threads'];
export const ENHANCEMENTS=['showProducts','visualTouchups','addMusic','textImprovements','multiImageToVideo','addAnimation','relevantComments','enhanceCta','productBrowsing'];
export const NAME_TOKENS=['number','group','angle','date','product','campaign'];
const str=(v,max,{req=false,allow=null}={})=>{if(v===undefined||v===null||v==='')return req?null:'';if(typeof v!=='string'||v.includes('\0')||v.length>max)return null;const t=v.trim();if(req&&!t)return null;if(allow&&t&&!allow.test(t))return null;return t;};
const num=(v,min,max,{nullable=false,int=false}={})=>{if(v===undefined||v===null||v==='')return nullable?'':null;const n=typeof v==='number'?v:Number(v);if(!Number.isFinite(n)||n<min||n>max||(int&&!Number.isInteger(n)))return null;return n;};
const pick=(v,list,def)=>v===undefined?def:list.includes(v)?v:null;
const bool=(v,def=false)=>v===undefined?def:typeof v==='boolean'?v:null;
export function defaultTemplate(strategy='CBO'){return{name:'default '+strategy.toLowerCase(),objective:'sales',budgetStrategy:strategy,adSets:1,adsPerSet:5,accountLabel:'',pageLabel:'',instagramLabel:'',pixelLabel:'',conversionEvent:'Purchase',aiCopy:true,copyInstructions:'',cta:'SHOP_NOW',dailyBudget:300,spendLimit:'',durationDays:'',start:'now',countries:['EG'],excludedRegions:'',ageMin:18,ageMax:65,gender:'all',advantagePlus:true,placements:['facebook','instagram'],manualPlacements:false,devices:'all',brandSafety:'expanded',enhancements:Object.fromEntries(ENHANCEMENTS.map(k=>[k,false])),advanced:{bidStrategy:'lowest-cost',attribution:'7d-click-1d-view',utmSource:'facebook',utmMedium:'paid',utmCampaign:'{campaign}',reviewBeforeLaunch:true,stopLossEnabled:false,stopLossSpend:''},namingPattern:'{date}-{angle}-{product}'};}
export function validateTemplate(x){
 if(!x||typeof x!=='object'||Array.isArray(x))return null;const d=defaultTemplate(x.budgetStrategy==='ABO'?'ABO':'CBO'),o={};
 o.name=str(x.name,80,{req:true});o.objective=pick(x.objective,ENUM.objective,d.objective);o.budgetStrategy=pick(x.budgetStrategy,ENUM.budgetStrategy,d.budgetStrategy);
 o.adSets=num(x.adSets??d.adSets,1,10,{int:true});o.adsPerSet=num(x.adsPerSet??d.adsPerSet,1,20,{int:true});
 for(const k of['accountLabel','pageLabel','instagramLabel','pixelLabel'])o[k]=str(x[k],160);
 o.conversionEvent=pick(x.conversionEvent,ENUM.conversionEvent,d.conversionEvent);o.aiCopy=bool(x.aiCopy,d.aiCopy);o.copyInstructions=str(x.copyInstructions,1000);o.cta=pick(x.cta,ENUM.cta,d.cta);
 o.dailyBudget=num(x.dailyBudget??d.dailyBudget,0,1000000);o.spendLimit=num(x.spendLimit,0,100000000,{nullable:true});o.durationDays=num(x.durationDays,1,365,{nullable:true,int:true});o.start=pick(x.start,ENUM.start,d.start);
 o.countries=x.countries===undefined?d.countries:Array.isArray(x.countries)&&x.countries.length>=1&&x.countries.length<=COUNTRIES.length&&x.countries.every(c=>COUNTRIES.includes(c))?[...new Set(x.countries)]:null;
 o.excludedRegions=str(x.excludedRegions,500);o.ageMin=num(x.ageMin??d.ageMin,18,64,{int:true});o.ageMax=num(x.ageMax??d.ageMax,19,65,{int:true});o.gender=pick(x.gender,ENUM.gender,d.gender);o.advantagePlus=bool(x.advantagePlus,d.advantagePlus);
 o.placements=x.placements===undefined?d.placements:Array.isArray(x.placements)&&x.placements.length>=1&&x.placements.every(p=>PLACEMENTS.includes(p))?[...new Set(x.placements)]:null;
 o.manualPlacements=bool(x.manualPlacements,d.manualPlacements);o.devices=pick(x.devices,ENUM.devices,d.devices);o.brandSafety=pick(x.brandSafety,ENUM.brandSafety,d.brandSafety);
 const en=x.enhancements===undefined?d.enhancements:x.enhancements;if(!en||typeof en!=='object'||Array.isArray(en)||Object.keys(en).some(k=>!ENHANCEMENTS.includes(k)))return null;o.enhancements={};for(const k of ENHANCEMENTS){const b=bool(en[k],false);if(b===null)return null;o.enhancements[k]=b;}
 const a=x.advanced===undefined?d.advanced:x.advanced;if(!a||typeof a!=='object'||Array.isArray(a))return null;
 o.advanced={bidStrategy:pick(a.bidStrategy,ENUM.bidStrategy,d.advanced.bidStrategy),attribution:pick(a.attribution,ENUM.attribution,d.advanced.attribution),utmSource:str(a.utmSource??d.advanced.utmSource,80,{allow:/^[\w{}.\- ]+$/}),utmMedium:str(a.utmMedium??d.advanced.utmMedium,80,{allow:/^[\w{}.\- ]+$/}),utmCampaign:str(a.utmCampaign??d.advanced.utmCampaign,80,{allow:/^[\w{}.\- ]+$/}),reviewBeforeLaunch:bool(a.reviewBeforeLaunch,true),stopLossEnabled:bool(a.stopLossEnabled,false),stopLossSpend:num(a.stopLossSpend,0,100000000,{nullable:true})};
 o.namingPattern=str(x.namingPattern??d.namingPattern,120,{allow:/^(?:[^{}<>\\]|\{(?:number|group|angle|date|product|campaign)\})*$/});
 if(o.ageMin!==null&&o.ageMax!==null&&o.ageMax<=o.ageMin)return null;
 if(o.advanced.reviewBeforeLaunch!==true&&o.advanced.reviewBeforeLaunch!==false)return null;
 for(const v of Object.values(o))if(v===null)return null;for(const v of Object.values(o.advanced))if(v===null)return null;
 return o;
}
export function templateManifest(row){return{id:row.id,template:row.template,version:row.version,schema:'onenest-campaign-template-v1',localOnly:true,launchEnabled:false,providerCalls:false,creditsCharged:0,externalSend:false};}
