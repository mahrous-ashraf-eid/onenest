import {test} from 'node:test';import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';import {fixtureDatabaseDir} from './fixture-database.mjs';import {offlineWebhookVerifier} from '../src/offline-webhook-verifier.mjs';
process.env.PG_PORT='5909';process.env.PG_DATA_DIR=fixtureDatabaseDir();
const {bootDb,withCtx,ProviderIngressContextError}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');
test('synthetic verifier-to-existing issuer revision race fails for Meta/store; current context still fences later rotation',async()=>{
 const p=await bootDb({fresh:true,owner:true});
 try {
  const repo=new Repo(p),s=await repo.signup({email:'verifier441@fixture.test',password:'fixture-only',businessName:'Fixture'}),u=await repo.userByToken(s.token);
  Object.assign(u,{_sessionHash:tokenHash(s.token),sigTenant:s.tenantId,tenantSig:await repo.issueTenantContext(s.token,s.tenantId)});
  for(const kind of ['meta','store']) {
   const ch=await repo.createChannel(u,s.tenantId,{name:'Fixture '+kind}),channelId=ch.channel.id;let version=0;
   const set=()=>kind==='meta'?repo.setChannelMetaConfig(u,s.tenantId,channelId,{phoneNumberId:'12345',verifyToken:'synthetic-verify-token',appSecret:'synthetic-secret-'+(++version),platform:'messenger'}):repo.setStoreConnectionConfig(u,s.tenantId,channelId,{platform:'wuilt',storeId:'fixture-store',webhookSecret:'synthetic-secret-'+(++version)});
   assert.equal((await set()).ok,true);
   const getter=kind==='meta'?'get_channel_meta_config':'get_store_connection_config',issuer=kind==='meta'?'issue_meta_channel_context':'issue_store_channel_context';
   const verify=offlineWebhookVerifier({resolve:async({purpose,channelId})=>{const row=(await p.authPool.query('select '+getter+'($1) c',[channelId])).rows[0].c;return row?{purpose,channelId,revision:row.revision,secret:kind==='meta'?row.appSecret:row.webhookSecret}:null;}});
   const body=Buffer.from('{"fixture":true}');
   const request=()=>({purpose:kind+'-delivery',channelId,body,signature:'sha256='+createHmac('sha256','synthetic-secret-'+version).update(body).digest('hex')});
   const verified=await verify(request());assert.equal(verified.state,'verified');
   // Explicit injection point in contract sequence: rotate after verification, before issuer.
   await set();
   assert.equal((await p.authPool.query('select '+issuer+'($1,$2) c',[channelId,verified.configRevision])).rows[0].c,null);
   const current=await verify(request());assert.equal(current.state,'verified');
   const ctx=(await p.authPool.query('select '+issuer+'($1,$2) c',[channelId,current.configRevision])).rows[0].c;assert.equal(typeof ctx,'string');
   const run=()=>withCtx(p.appPool,{tenantId:s.tenantId,channelId,tenantSig:ctx.slice(ctx.indexOf(':')+1)},async c=>(await c.query('select tenant_channel_ctx_valid() v')).rows[0].v);
   assert.equal(await run(),true);await set();await assert.rejects(run(),e=>e instanceof ProviderIngressContextError&&e.code==='42501');
  }
  for(const table of ['inbox_messages','store_webhook_events'])assert.equal((await p.adminPool.query('select count(*)::int n from '+table)).rows[0].n,0);
 } finally {await p.stop();}
});
