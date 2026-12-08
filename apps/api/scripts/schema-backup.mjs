import {recoverFixtureRole} from './recover-fixture-role.mjs';
// Reproducible schema-only snapshot/restore proof for a project without merchant data.
// No DATABASE_URL accepted: these modes intentionally use isolated local fixtures.
import {execFileSync} from 'node:child_process';
import {writeFile,readFile,readdir,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
if(process.env.DATABASE_URL)throw new Error('This schema-only fixture utility refuses external DATABASE_URL');
const [mode,dir]=process.argv.slice(2);
if(!['snapshot','verify'].includes(mode)||!dir||!process.env.PG_DATA_DIR||!process.env.PG_PORT)throw new Error('Usage: PG_DATA_DIR=<new isolated path> PG_PORT=<free port> node schema-backup.mjs snapshot|verify <output directory>');
try{await access(process.env.PG_DATA_DIR+'/PG_VERSION');throw new Error('Refusing an existing database directory; choose a new isolated path');}catch(e){if(e.code!=='ENOENT')throw e;}
const {bootDb}=await import('../src/db.mjs');const {Repo,tokenHash}=await import('../src/repo.mjs');
const pools=await bootDb({fresh:true,owner:true});
const env={...process.env,PGPASSWORD:'wakeel'}; // documented local dev bootstrap only, never archived
const common=['-h','127.0.0.1','-p',process.env.PG_PORT,'-U','wakeel','-d','wakeel'];
const files=(await readdir(new URL('../migrations/',import.meta.url))).filter(x=>x.endsWith('.sql')).sort();
try{
 if(mode==='snapshot'){
  const empty=(await pools.adminPool.query('select (select count(*) from users)::int users,(select count(*) from products)::int products,(select count(*) from orders)::int orders')).rows[0];
  if(Object.values(empty).some(x=>x!==0))throw new Error('Expected empty schema fixture');
  execFileSync(process.env.PG_DUMP_BIN||'pg_dump',[...common,'--schema-only','--no-owner','--format=custom','--file',dir+'/schema-only.dump'],{env,stdio:'pipe'});
  const bytes=await readFile(dir+'/schema-only.dump');
  await writeFile(dir+'/schema-manifest.json',JSON.stringify({kind:'schema-only-no-merchant-records',schemaSha256:createHash('sha256').update(bytes).digest('hex'),migrations:files,emptySource:empty,containsSecrets:false,containsRolePasswords:false,containsSessions:false},null,2));
  console.log(JSON.stringify({snapshot:true,migrations:files.length,emptySource:empty}));
 }else{
  const manifest=JSON.parse(await readFile(dir+'/schema-manifest.json','utf8'));const bytes=await readFile(dir+'/schema-only.dump');
  if(createHash('sha256').update(bytes).digest('hex')!==manifest.schemaSha256||JSON.stringify(files)!==JSON.stringify(manifest.migrations))throw new Error('Schema/source manifest mismatch');
  // bootDb provisions local roles. Delete target schema so the actual archive must
  // reconstruct it; do not mistake successful migration bootstrap for restoration.
  await pools.adminPool.query('drop schema public cascade; create schema public');
  execFileSync(process.env.PG_RESTORE_BIN||'pg_restore',[...common,'--exit-on-error','--no-owner',dir+'/schema-only.dump'],{env,stdio:'pipe'});
  await recoverFixtureRole(pools.adminPool);
  for(const f of files)await pools.adminPool.query('insert into _migrations(name) values($1)',[f]);
  // Keys are fresh for this isolated instance, never restored from user data.
  await pools.adminPool.query("insert into db_secrets(key,value) values('tenant_ctx',encode(gen_random_bytes(32),'hex')),('connector_cred',encode(gen_random_bytes(32),'hex'))");
  await pools.adminPool.query("insert into app_settings(key,value) values('trial_rate_cap','60')");
  const empty=(await pools.adminPool.query('select (select count(*) from users)::int users,(select count(*) from products)::int products,(select count(*) from orders)::int orders')).rows[0];
  const repo=new Repo(pools);const s=await repo.signup({email:'restore-proof@synthetic.test',password:'synthetic-proof-only',businessName:'Restore proof'});if(s.error)throw new Error('Restored signup failed');
  const user=await repo.userByToken(s.token);Object.assign(user,{_sessionHash:tokenHash(s.token),sigTenant:s.tenantId,tenantSig:await repo.issueTenantContext(s.token,s.tenantId)});
  const product=await repo.addProduct(user,s.tenantId,{title:'Synthetic restore product',price:12.5,stock:3});
  const listed=await repo.listProducts(user,s.tenantId);const balance=await repo.balance(user,s.tenantId);
  if(product.error||listed.products.length!==1||balance.balance!==20)throw new Error('Restored behavior check failed');
  const rls=(await pools.adminPool.query("select count(*)::int n from pg_class where relnamespace='public'::regnamespace and relrowsecurity")).rows[0].n;
  const result={restored:true,sourceKind:manifest.kind,schemaHashMatched:true,migrationCount:files.length,emptyBeforeProof:empty,syntheticSignup:true,syntheticProduct:{price:listed.products[0].price,stock:listed.products[0].stock},syntheticCreditBalance:balance.balance,rlsTableCount:rls,noExternalCalls:true,proofDataNotIncludedInArchive:true};
  await writeFile(dir+'/restore-proof.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }
}finally{await pools.stop();}
