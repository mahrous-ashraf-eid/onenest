import{fixtureDatabaseDir}from'./fixture-database.mjs';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5499';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx}=await import('../src/db.mjs');
const {Repo,tokenHash}=await import('../src/repo.mjs');
let pools,repo,n=0;
before(async()=>{pools=await bootDb({fresh:true,owner:true});repo=new Repo(pools);});
after(async()=>{await pools.stop();});
async function fresh(){const s=await repo.signup({email:`cc${++n}@x.test`,password:'test-only-password',businessName:'Creds'});return {...s,ctx:{tenantId:s.tenantId,userId:s.userId,sessionHash:tokenHash(s.token),tenantSig:await repo.issueTenantContext(s.token,s.tenantId)}};}
const q=(s,sql,args=[])=>withCtx(pools.appPool,s.ctx,async c=>(await c.query(sql,args)).rows[0]?.r);

test('store, status and revoke without any plaintext path',async()=>{
 const s=await fresh();
 const st=await q(s,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','fixture-token-123456']);
 assert.equal(st.status,'active');assert.equal(st.sendAuthorized,false);assert.ok(!JSON.stringify(st).includes('fixture-token'));
 const status=await q(s,'select connector_credential_status($1,$2) as r',['wuilt','store_abc123']);
 assert.equal(status.status,'active');assert.ok(status.id);assert.ok(!JSON.stringify(status).includes('fixture-token'));
 const rv=await q(s,'select revoke_connector_credential($1) as r',[st.id]);
 assert.equal(rv.status,'revoked');
 assert.equal((await q(s,'select connector_credential_status($1,$2) as r',['wuilt','store_abc123'])).status,'absent');
});

test('rotation keeps one active credential; old one revoked atomically',async()=>{
 const s=await fresh();
 const a=await q(s,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','fixture-token-old-1']);
 const b=await q(s,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','fixture-token-new-2']);
 const rows=(await pools.adminPool.query('select status from connector_credentials where tenant_id=$1 order by id',[s.tenantId])).rows;
 assert.deepEqual(rows.map(r=>r.status),['revoked','active']);
 assert.notEqual(a.id,b.id);
});

test('table is inaccessible to the app role and secrets are server-side encrypted',async()=>{
 const s=await fresh();
 await q(s,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','fixture-token-secret']);
 await assert.rejects(withCtx(pools.appPool,s.ctx,c=>c.query('select * from connector_credentials')));
 const raw=(await pools.adminPool.query('select credential_enc from connector_credentials where tenant_id=$1',[s.tenantId])).rows[0];
 assert.ok(!raw.credential_enc.toString().includes('fixture-token-secret'));
});

test('cross-tenant isolation and input validation',async()=>{
 const a=await fresh();const b=await fresh();
 const st=await q(a,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','fixture-token-123456']);
 assert.equal((await q(b,'select revoke_connector_credential($1) as r',[st.id])).error,'not-found');
 assert.equal((await q(b,'select connector_credential_status($1,$2) as r',['wuilt','store_abc123'])).status,'absent');
 assert.equal((await q(a,'select store_connector_credential($1,$2,$3) as r',['wuilt','store_abc123','short'])).error,'invalid-secret');
});
