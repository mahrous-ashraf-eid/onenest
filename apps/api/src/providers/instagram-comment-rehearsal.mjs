// Explicit offline bridge. No listener, secret lookup, provider request or worker activation.
import{createHash}from'node:crypto';
import{signedRehearsalJson}from'./comment-rehearsal-json.mjs';
const id=v=>typeof v==='string'&&v.length>0&&v.length<=200&&!/[\s\x00-\x1f]/u.test(v);
export function instagramCommentPostRef(accountId,mediaId){if(!id(accountId)||!id(mediaId))throw Error('invalid-comment-reference');return 'ig:'+createHash('sha256').update(JSON.stringify([accountId,mediaId])).digest('hex');}
export function instagramCommentRehearsal({repo,user,tenantId,accountId,appSecret,mode}={}){
 if(mode!=='offline-rehearsal'||process.env.NODE_ENV==='production'||typeof repo?.simulateComment!=='function'||!user||typeof tenantId!=='string'||!id(accountId)||typeof appSecret!=='string'||appSecret.length<8||appSecret.length>4096)throw Error('invalid-comment-rehearsal');
 user=structuredClone(user);
 return Object.freeze({async accept({rawBody,signature}={}){
  let event,sourceTime;
  try{
   const root=signedRehearsalJson(rawBody,signature,appSecret);
   // Only documented Instagram Login single direct entry. No changes/comment_id aliases.
   if(!Array.isArray(root)||root.length!==1||root[0]?.object!=='instagram'||!Array.isArray(root[0].entry)||root[0].entry.length!==1)throw Error();
   const e=root[0].entry[0],v=e?.value;if(e.id!==accountId||e.field!=='comments'||e.changes!==undefined||!Number.isSafeInteger(e.time)||e.time<0||!v||Array.isArray(v)||!id(v.id)||v.comment_id!==undefined||!id(v.media?.id)||!id(v.from?.id)||typeof v.from.username!=='string'||!v.from.username.trim()||v.from.username.length>120||typeof v.text!=='string'||!v.text.trim()||v.text.length>2000||[v.text,v.from.username].some(x=>x.includes('\0'))||v.parent_id!==undefined&&!id(v.parent_id))throw Error();
   sourceTime=e.time;event={accountId,commentId:v.id,mediaId:v.media.id,senderId:v.from.id,username:v.from.username,text:v.text,parentId:v.parent_id??null};
  }catch{return{error:400,message:'comment-notification-unverifiable',providerVerified:false,externalSend:false};}
  const fingerprint=createHash('sha256').update(JSON.stringify(event)).digest('hex');
  const result=await repo.simulateComment(user,tenantId,{postRef:instagramCommentPostRef(accountId,event.mediaId),commenterName:event.username,body:event.text,eventId:'ig-comment:'+createHash('sha256').update(JSON.stringify([accountId,event.commentId])).digest('hex'),channel:'simulated-instagram',isTopLevel:event.parentId===null},{state:'offline-instagram-notification-rehearsal',...event,sourceTime,fingerprint,providerVerified:false,externalSend:false});
  return{...result,postRef:instagramCommentPostRef(accountId,event.mediaId),providerVerified:false,externalSend:false};
 }});
}
