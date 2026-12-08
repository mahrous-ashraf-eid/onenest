// Test-only subprocess fixture. Connects only to the local disposable test DB.
import pg from 'pg';
import {ShopperSandbox,MockMessageAdapter,MockStoreAdapter} from '../src/shopper-sandbox.mjs';
if(!process.send || process.env.SHOPPER_CRASH_TEST!=='1') throw new Error('IPC test fixture only');
const pool=new pg.Pool({host:'127.0.0.1',port:Number(process.env.PG_PORT),database:'wakeel',user:'wakeel_app',password:'wakeel_app_dev'});
const pause=async stage=>{process.send({stage});await new Promise(()=>{});};
class PausedMessages extends MockMessageAdapter {
 constructor(pool,pauseAfter=1){super(pool);this.pauseAfter=pauseAfter;this.n=0;}
 async send(...args){const receipt=await super.send(...args);if(++this.n===this.pauseAfter)await pause('mock_accepted');return receipt;}
}
class PausedStore extends MockStoreAdapter {
 async reserve(...args){await super.reserve(...args);await pause('stock_reserved_uncommitted');}
}
process.once('message',async({mode,tenantId,input,actorId,tenantSig,sessionHash,userId})=>{
 try{
  const service=new ShopperSandbox(pool,{
   ...(['after-accept','second-accept'].includes(mode)?{messages:new PausedMessages(pool,mode==='second-accept'?2:1)}:{}),
   ...(mode==='after-reserve'?{store:new PausedStore()}:{}),
  });
  const result=mode==='after-reserve'?await service.confirm(tenantId,input,{actorId,tenantSig,sessionHash,userId}):await service.dispatch(tenantId,{tenantSig,sessionHash,userId});
  process.send({stage:'completed',count:result.results?.length});
  await pool.end();process.disconnect();
 }catch{process.send({stage:'failed'});await pool.end();process.exitCode=1;process.disconnect();}
});
