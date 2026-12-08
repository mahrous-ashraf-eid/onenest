// Fixture-only trusted owner impersonation. Never a runtime broker connection.
export function custodyRoleFixturePool(ownerPool){return{connect:async()=>{const c=await ownerPool.connect(),query=c.query.bind(c);return{query:async(sql,args)=>sql==='begin'?query('begin;set local role wakeel_custody'):query(sql,args),release:()=>c.release()};}};}
