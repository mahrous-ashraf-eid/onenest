import test from 'node:test';
import assert from 'node:assert/strict';
process.env.PG_PORT='5591';process.env.PG_DATA_DIR='/tmp/on-audit-pg';process.env.AI_PROVIDER='mock';process.env.DB_STATEMENT_TIMEOUT_MS='800';
const {bootDb}=await import('../src/db.mjs');
test('runtime pools cancel runaway statements (audit C17/C10)',async()=>{
  const pools=await bootDb({fresh:true,owner:true});
  try{
    for(const p of [pools.appPool,pools.authPool,pools.platformPool]){
      await assert.rejects(()=>p.query('select pg_sleep(5)'),/statement timeout/);
    }
    const ok=await pools.appPool.query('select 1 as x');assert.equal(ok.rows[0].x,1);
  }finally{await pools.stop();}
});
