const FRANCO=[[/\b(b\s?kam|bekam|bkaam|bikam)\b/g,'بكام'],[/\b(se3r|s3r|si3r|el\s?se3r)\b/g,'سعر'],[/\b(fen|fein|feen)\b/g,'فين'],[/\b(3ayez|3ayz|3ayza|aiz|ayez|3ayeza)\b/g,'عايز'],[/\b(mawgood|mawgoda|mawgod|mogod)\b/g,'موجود'],[/\b(mt[a3]h|mtah|mat[a3]h)\b/g,'متاح'],[/\b(shipping|sho7n|shahn)\b/g,'شحن'],[/\b(tawsil|twsil|delivery)\b/g,'توصيل']];
export const normalizeComment=s=>{let t=String(s).normalize('NFKC').toLowerCase().replace(/[\u0660-\u0669]/g,d=>String(d.charCodeAt(0)-0x660)).replace(/\u0640/g,'').replace(/[أإآٱ]/g,'ا').replace(/[\u064b-\u065f\u0670]/g,'').replace(/ى/g,'ي').replace(/([\u0621-\u064a])\1{2,}/g,'$1');for(const [re,ar] of FRANCO)t=t.replace(re,ar);return t};
const text=(v,n)=>typeof v==='string'&&v.length<=n&&!v.includes('\0');
export function validateCommentConfig(body){
 if(!body||typeof body.enabled!=='boolean'||!Number.isInteger(body.expectedVersion)||body.expectedVersion<0||!Array.isArray(body.rules)||body.rules.length>40)return 'إعدادات القواعد غير صالحة';
 const ids=new Set();
 for(const r of body.rules){
  if(!r||!text(r.id,80)||!r.id||ids.has(r.id)||!text(r.name,100)||!r.name.trim()||typeof r.enabled!=='boolean'||!['all','simulated-facebook','simulated-instagram'].includes(r.channel)||!['all','keywords'].includes(r.trigger)||typeof r.topLevelOnly!=='boolean'||!Array.isArray(r.keywords)||r.keywords.length>30||r.keywords.some(k=>!text(k,100)||!k.trim())||(r.trigger==='keywords'&&!r.keywords.length)||!Array.isArray(r.publicReplies)||r.publicReplies.length>10||r.publicReplies.some(v=>!text(v,2000)||!v.trim())||!text(r.privateMessage,2000)||(!r.publicReplies.length&&!r.privateMessage.trim())||![0,30,60,120,300].includes(r.delaySeconds))return 'راجع الاسم والنطاق والكلمات والردود والتأخير';
  if([...r.publicReplies,r.privateMessage].some(v=>[...v.matchAll(/\{([^}]+)\}/g)].some(m=>!['first_name','full_name'].includes(m[1]))))return 'المتغيرات المتاحة: first_name وfull_name';
  if(r.productReply!==undefined){const x=r.productReply;if(!x||typeof x.enabled!=='boolean'||!Array.isArray(x.publicReplies)||x.publicReplies.length>10||x.publicReplies.some(v=>!text(v,2000)||!v.trim())||!text(x.privateMessage,2000)||(x.enabled&&!x.publicReplies.length&&!x.privateMessage.trim())||[...x.publicReplies,x.privateMessage].some(v=>[...v.matchAll(/\{([^}]+)\}/g)].some(m=>!['first_name','full_name','product_name','product_price'].includes(m[1]))))return 'راجع ردود سياق المنتج والمتغيرات';}
  ids.add(r.id);
 }
 return null;
}
export function commentPreview(config,ctx,variant=0){
 if(!config.enabled)return {matched:false,reason:'paused',externalSend:false};
 const body=normalizeComment(ctx.body),rule=config.rules.find(r=>r.enabled&&(r.channel==='all'||r.channel===ctx.channel)&&(!r.topLevelOnly||ctx.isTopLevel!==false)&&(r.trigger==='all'||r.keywords.some(k=>body.includes(normalizeComment(k)))));
 if(!rule)return {matched:false,reason:'no_match',externalSend:false};
 const product=ctx.productContext,over=product&&rule.productReply?.enabled?rule.productReply:null;
 const replies=over?over.publicReplies:rule.publicReplies,privateMessage=over?over.privateMessage:rule.privateMessage;
 const vars={product_name:product?.title||'',product_price:product?Number(product.price).toFixed(2)+' جنيه':'',first_name:String(ctx.commenterName||'').trim().split(/\s+/)[0]||'',full_name:String(ctx.commenterName||'').trim()};
 const render=s=>s.replace(/\{(first_name|full_name|product_name|product_price)\}/g,(_,key)=>vars[key]);
 const publicReply=render(replies[(Math.abs(Number(variant))||0)%Math.max(1,replies.length)]||''),privateReply=render(privateMessage);
 if(publicReply.length>2000||privateReply.length>2000)return{matched:false,reason:'rendered_reply_too_long',externalSend:false};
 return {matched:true,ruleId:rule.id,ruleName:rule.name,publicReply,privateMessage:privateReply,productContext:over?product:null,delaySeconds:rule.delaySeconds,externalSend:false,reviewRequired:true};
}
