// Test-only owned database paths. Does not alter runtime boot or old fixed dirs.
import{mkdtempSync,existsSync,rmSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';
const owned=[];
export function fixtureDatabaseDir(){const path=mkdtempSync(join(tmpdir(),'onenest-core-fixture-'));owned.push(path);return path;}
process.on('exit',()=>{for(const path of owned){if(!existsSync(join(path,'postmaster.pid')))rmSync(path,{recursive:true,force:true});}});
