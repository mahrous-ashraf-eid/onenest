// Owner-only repository adapter, local fixture persistence without business effects.
import {withCtx} from './db.mjs';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
const flags={localFixture:true,sendAuthorized:false,businessWrites:false,mode:'local-fixture'};
const revision=(v,zero=false)=>typeof v==='string'&&(zero?/^(0|[1-9][0-9]{0,14})$/:/^[1-9][0-9]{0,14}$/).test(v);
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join('|')===[...ks].sort().join('|');
export async function fixtureRequest(repo,user,tenantId,action,{sourceId=null,reportId=null,rev=null,body={},cursor=null}={}){
 const member=await repo.membership(user,tenantId);if(!member)return{error:404,message:'غير موجود'};if(member.role!=='owner')return{error:403,message:'للمالك فقط'};
 const invalid=()=>({error:400,message:'بيانات المراجعة التجريبية غير صالحة'});let sql,args;
 const key=Buffer.from(createHash('sha256').update(user._sessionHash||'').digest());
 if(sourceId!==null&&!/^fs_[0-9a-f]{32}$/.test(sourceId))return invalid();
 if(action==='create'){if(!exact(body,['label'])||typeof body.label!=='string')return invalid();sql='fixture_source_create($1)';args=[body.label];}
 else if(action==='list'){let after=null,id=null;if(cursor){try{const [encoded,sig]=cursor.split('.');const expected=createHmac('sha256',key).update(encoded).digest('hex');if(!sig||sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return invalid();const c=JSON.parse(Buffer.from(encoded,'base64url'));if(!exact(c,['tenant','time','id'])||c.tenant!==tenantId)return invalid();after=c.time;id=c.id;}catch{return invalid();}}sql='fixture_source_list($1,$2)';args=[after,id];}
 else if(action==='mappingGet'){sql='fixture_mapping_get($1)';args=[sourceId];}
 else if(action==='mappingPut'){if(!exact(body,['expectedRevision','mappings'])||!revision(body.expectedRevision,true))return invalid();sql='fixture_mapping_replace($1,$2,$3::jsonb)';args=[sourceId,body.expectedRevision,JSON.stringify(body.mappings)];}
 else if(action==='snapshotPut'){sql='fixture_snapshot_put($1,$2::jsonb)';args=[sourceId,JSON.stringify(body)];}
 else if(action==='snapshotGet'){if(!revision(rev))return invalid();sql='fixture_snapshot_get($1,$2)';args=[sourceId,rev];}
 else if(action==='reportCreate'){if(!exact(body,['snapshotRevision','expectedMappingRevision'])||!revision(body.snapshotRevision)||!revision(body.expectedMappingRevision,true))return invalid();sql='fixture_report_create($1,$2,$3)';args=[sourceId,body.snapshotRevision,body.expectedMappingRevision];}
 else if(action==='reportGet'){if(!/^fr_[0-9a-f]{32}$/.test(reportId||''))return invalid();sql='fixture_report_get($1,$2)';args=[sourceId,reportId];}else return invalid();
 for(let attempt=0;attempt<3;attempt++)try{const data=await withCtx(repo.app,{...repo.tc(user,tenantId),repeatableRead:true},async c=>{await c.query("set local statement_timeout='5000ms';set local lock_timeout='1000ms'");return(await c.query('select public.'+sql+' as r',args)).rows[0].r;});
 if(action==='list'&&data.sources.length===20){const last=data.sources.at(-1);const encoded=Buffer.from(JSON.stringify({tenant:tenantId,time:last.createdAt,id:last.id})).toString('base64url');data.nextCursor=encoded+'.'+createHmac('sha256',key).update(encoded).digest('hex');}return{...flags,...data};
 }catch(e){if(e.code==='40001'&&attempt<2)continue;let status=e.detail==='404'?404:e.detail==='409'?409:e.code==='42501'?401:e.code==='54000'?413:['40001','55P03','57014'].includes(e.code)?503:e.code?.startsWith('22')?400:null;if(status)return{error:status,message:status===503?'أعد المحاولة بعد قليل':'تعذرت المراجعة التجريبية',code:status===409?'fixture_conflict':undefined};throw e;}
}
