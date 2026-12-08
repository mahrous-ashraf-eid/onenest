// Local-only demo. Refuses external DBs and production mode, binds loopback only.
if(process.env.DATABASE_URL || process.env.NODE_ENV==='production') throw new Error('Local mock demo only');
process.env.PG_PORT ||= '5459';
process.env.PG_DATA_DIR ||= '/tmp/wakeel-shopper-demo-pg';
const {bootDb}=await import('../src/db.mjs');
const {Repo}=await import('../src/repo.mjs');
const {createApp}=await import('../src/server.mjs');
const {ShopperSandbox}=await import('../src/shopper-sandbox.mjs');
const setup=await bootDb({owner:true});await setup.stop();
const pools=await bootDb();
const app=createApp(new Repo(pools),{shopperSandbox:new ShopperSandbox(pools.appPool)});
const port=Number(process.env.PORT || 8796);
await new Promise(r=>app.listen(port,'127.0.0.1',r));
console.log(`Local mock shopper demo: http://127.0.0.1:${port}/sandbox-shopper.html`);
let stopping=false;
async function stop(){if(stopping)return;stopping=true;app.closeAllConnections?.();await new Promise(r=>app.close(r));await pools.stop();}
process.on('SIGINT',()=>stop().then(()=>process.exit(0)));
process.on('SIGTERM',()=>stop().then(()=>process.exit(0)));
